#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/common/memorystream.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/base/ustring.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include <windows.h>
#include <ole2.h>
#include <avrt.h>
#include <wincrypt.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cmath>
#include <iostream>
#include <map>
#include <mutex>
#include <sstream>
#include <thread>

using namespace Steinberg;
using namespace Steinberg::Vst;
using Module = VST3::Hosting::Module;
using Fields = std::vector<std::string>;
constexpr int block = 256, capacity = 4096;

std::string clean(std::string s) {
    for (auto& c : s) if (static_cast<unsigned char>(c) < 32) c = ' ';
    return s;
}
std::string text(const wchar_t* t) {
    std::string s(WideCharToMultiByte(CP_UTF8, 0, t, -1, nullptr, 0, nullptr, nullptr), 0);
    WideCharToMultiByte(CP_UTF8, 0, t, -1, s.data(), int(s.size()), nullptr, nullptr);
    if (!s.empty()) s.pop_back();
    return clean(s);
}
std::wstring wide(const std::string& t) {
    std::wstring s(MultiByteToWideChar(CP_UTF8, 0, t.data(), int(t.size()), nullptr, 0), 0);
    MultiByteToWideChar(CP_UTF8, 0, t.data(), int(t.size()), s.data(), int(s.size()));
    return s;
}
std::string encode(MemoryStream& stream) {
    if (!stream.getSize()) return "-";
    if (stream.getSize() > 8 * 1024 * 1024) throw std::length_error("state");
    auto bytes = reinterpret_cast<BYTE*>(stream.getData());
    DWORD size = DWORD(stream.getSize()), n = 0, flags = CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF;
    CryptBinaryToStringA(bytes, size, flags, nullptr, &n);
    std::string result(n, 0);
    if (!CryptBinaryToStringA(bytes, size, flags, result.data(), &n)) throw std::runtime_error("state");
    result.resize(n);
    return result;
}
void decode(const std::string& value, MemoryStream& stream) {
    if (value == "-") return;
    DWORD n = DWORD(value.size());
    std::vector<BYTE> bytes(n);
    if (!CryptStringToBinaryA(value.data(), n, CRYPT_STRING_BASE64, bytes.data(), &n, nullptr, nullptr))
        throw std::runtime_error("state");
    stream.write(bytes.data(), n, nullptr);
    stream.seek(0, 0, nullptr);
}

struct App : HostApplication {
    tresult PLUGIN_API getName(String128 name) override {
        UString(name, 128).fromAscii("LiveChanger");
        return kResultOk;
    }
};

struct Effect : U::ImplementsNonDestroyable<U::Directly<IComponentHandler, IPlugFrame>> {
    Module::Ptr module;
    PlugProvider provider;
    IPtr<IComponent> component;
    IPtr<IEditController> controller;
    IPtr<IAudioProcessor> processor;
    HostProcessData data;
    ParameterChanges input, output;
    ParameterChangeTransfer edits{8192}, feedback{8192};
    ProcessContext context{};
    IPtr<IPlugView> view;
    HWND window{};
    RECT saved{};
    bool resizing{}, active{}, processing{};
    std::atomic<int32> restart{};
    std::atomic<uint32> latency{};
    std::atomic<bool> pending{};
    float mix{};

    Effect(Module::Ptr m, const VST3::Hosting::ClassInfo& info)
        : module(m), provider(m->getFactory(), info) {}
    ~Effect() {
        close();
        if (processing) processor->setProcessing(false);
        if (active) component->setActive(false);
        if (controller) controller->setComponentHandler(nullptr);
    }
    bool setup(const Fields& args) {
        provider.initialize();
        component = provider.getComponentPtr();
        controller = provider.getControllerPtr();
        if (!component || !(processor = U::cast<IAudioProcessor>(component)) ||
            processor->canProcessSampleSize(kSample32) != kResultOk) return false;
        if (controller) controller->setComponentHandler(this);
        MemoryStream state, ui;
        decode(args.at(4), state);
        decode(args.at(5), ui);
        if (state.getSize()) {
            if (component->setState(&state) != kResultOk) return false;
            pending = true;
        } else component->getState(&state);
        if (controller) {
            state.seek(0, 0, nullptr);
            controller->setComponentState(&state);
            if (ui.getSize()) controller->setState(&ui);
            int count = std::clamp(controller->getParameterCount(), 1, 8192);
            input.setMaxParameters(count);
            output.setMaxParameters(count);
        }
        std::istringstream pos(args.at(6));
        pos >> saved.left >> saved.top >> saved.right >> saved.bottom;
        auto stereo = SpeakerArr::kStereo;
        processor->setBusArrangements(&stereo, 1, &stereo, 1);
        for (auto direction : {kInput, kOutput}) {
            BusInfo bus{};
            if (component->getBusInfo(kAudio, direction, 0, bus) != kResultOk || bus.channelCount != 2)
                return false;
            for (int i = 0; i < component->getBusCount(kAudio, direction); ++i)
                component->activateBus(kAudio, direction, i, i == 0);
        }
        ProcessSetup setup{kRealtime, kSample32, block, 48000.};
        if (processor->setupProcessing(setup) != kResultOk ||
            !data.prepare(*component, block, kSample32)) return false;
        context.sampleRate = 48000;
        context.state = ProcessContext::kPlaying;
        data.processContext = &context;
        data.inputParameterChanges = &input;
        data.outputParameterChanges = &output;
        for (int i = 1; i < data.numInputs; ++i) {
            auto& bus = data.inputs[i];
            bus.silenceFlags = ~uint64(0);
            for (int j = 0; j < bus.numChannels; ++j) std::fill_n(bus.channelBuffers32[j], block, 0.f);
        }
        if (component->setActive(true) != kResultOk) return false;
        active = true;
        latency = processor->getLatencySamples();
        processor->setProcessing(true);
        processing = true;
        return true;
    }
    tresult PLUGIN_API beginEdit(ParamID) override { return kResultOk; }
    tresult PLUGIN_API endEdit(ParamID) override { return kResultOk; }
    tresult PLUGIN_API performEdit(ParamID id, ParamValue v) override {
        edits.addChange(id, v, 0);
        pending = true;
        return kResultOk;
    }
    tresult PLUGIN_API restartComponent(int32 flags) override {
        restart.fetch_or(flags);
        return kResultOk;
    }
    void update() {
        ParamID id;
        ParamValue v;
        int32 offset;
        while (controller && feedback.getNextChange(id, v, offset)) controller->setParamNormalized(id, v);
        if (restart.exchange(0)) latency = processor->getLatencySamples();
    }
    void render(float* samples, int n, bool enabled, bool flush = false) {
        if (!flush && !enabled && mix <= 0) return;
        pending = false;
        input.clearQueue();
        output.clearQueue();
        edits.transferChangesTo(input);
        data.numSamples = n;
        data.inputs[0].silenceFlags = data.outputs[0].silenceFlags = 0;
        for (int c = 0; c < 2; ++c) {
            std::fill_n(data.outputs[0].channelBuffers32[c], n, 0.f);
            for (int i = 0; i < n; ++i) data.inputs[0].channelBuffers32[c][i] = samples[2*i+c];
        }
        if (processor->process(data) != kResultOk) ExitProcess(4);
        feedback.transferChangesFrom(output);
        if (flush) return;
        context.projectTimeSamples += n;
        for (int i = 0; i < n; ++i) {
            mix = std::clamp(mix + (enabled ? 1.f : -1.f) / block, 0.f, 1.f);
            for (int c = 0; c < 2; ++c) {
                auto& dry = samples[2*i+c];
                float wet = (data.outputs[0].silenceFlags & (1ull << c)) ? 0.f : data.outputs[0].channelBuffers32[c][i];
                if (!std::isfinite(wet)) ExitProcess(5);
                dry += (wet - dry) * mix;
            }
        }
    }
    std::string snapshot() {
        MemoryStream state, ui;
        if (component->getState(&state) != kResultOk) return "error";
        if (controller) controller->getState(&ui);
        remember();
        std::ostringstream s;
        s << encode(state) << '\t' << encode(ui) << '\t' << saved.left << ' ' << saved.top << ' '
          << saved.right << ' ' << saved.bottom;
        return s.str();
    }
    std::string parameters() {
        std::ostringstream s;
        s << "params";
        if (controller) for (int i = 0; i < std::min(8192, controller->getParameterCount()); ++i) {
            ParameterInfo p{};
            if (controller->getParameterInfo(i, p) != kResultOk ||
                (p.flags & (ParameterInfo::kIsReadOnly | ParameterInfo::kIsHidden))) continue;
            s << '\t' << p.id << '\t' << text(reinterpret_cast<wchar_t*>(p.title))
              << '\t' << p.stepCount << '\t' << controller->getParamNormalized(p.id);
        }
        return s.str();
    }
    void remember() {
        if (window && !IsIconic(window)) GetWindowRect(window, &saved);
    }
    void close() {
        remember();
        if (view) {
            view->removed();
            view->setFrame(nullptr);
            view.reset();
        }
        if (window) DestroyWindow(window);
        window = nullptr;
    }
    static LRESULT CALLBACK editor(HWND h, UINT msg, WPARAM w, LPARAM l) {
        auto self = reinterpret_cast<Effect*>(GetWindowLongPtr(h, GWLP_USERDATA));
        if (self && self->view) {
            if (msg == WM_CLOSE) { self->close(); return 0; }
            if (msg == WM_SIZE && w != SIZE_MINIMIZED && !self->resizing && self->view->canResize() == kResultTrue) {
                ViewRect r{0, 0, LOWORD(l), HIWORD(l)};
                self->view->checkSizeConstraint(&r);
                self->resizeView(self->view, &r);
                return 0;
            }
        }
        return DefWindowProc(h, msg, w, l);
    }
    tresult PLUGIN_API resizeView(IPlugView* source, ViewRect* size) override {
        if (!window || !size || source != view.get() || resizing) return kResultFalse;
        resizing = true;
        RECT r{0, 0, size->getWidth(), size->getHeight()};
        AdjustWindowRectExForDpi(&r, GetWindowLong(window, GWL_STYLE), FALSE, 0, GetDpiForWindow(window));
        SetWindowPos(window, nullptr, 0, 0, r.right-r.left, r.bottom-r.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
        view->onSize(size);
        resizing = false;
        return kResultOk;
    }
    bool open() {
        if (window) { ShowWindow(window, SW_RESTORE); SetForegroundWindow(window); return true; }
        if (!controller) return false;
        view = owned(controller->createView(ViewType::kEditor));
        if (!view || view->isPlatformTypeSupported(kPlatformTypeHWND) != kResultTrue) { view.reset(); return false; }
        bool flexible = view->canResize() == kResultTrue;
        DWORD style = WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN | (flexible ? WS_THICKFRAME : 0);
        bool restore = MonitorFromRect(&saved, MONITOR_DEFAULTTONULL) && saved.right > saved.left;
        window = CreateWindow(L"LiveChangerEditor", wide(provider.getClassInfo().name()).c_str(), style,
            restore ? saved.left : CW_USEDEFAULT, saved.top, 400, 300, nullptr, nullptr, GetModuleHandle(nullptr), nullptr);
        if (!window) { view.reset(); return false; }
        view->setFrame(this);
        ViewRect r{0, 0, 400, 300};
        view->getSize(&r);
        if (restore && flexible) {
            RECT chrome{};
            AdjustWindowRectExForDpi(&chrome, style, FALSE, 0, GetDpiForWindow(window));
            r = {0, 0, int(saved.right-saved.left-chrome.right+chrome.left), int(saved.bottom-saved.top-chrome.bottom+chrome.top)};
            view->checkSizeConstraint(&r);
        }
        resizeView(view, &r);
        if (view->attached(window, kPlatformTypeHWND) != kResultOk) {
            view->setFrame(nullptr);
            view.reset();
            close();
            return false;
        }
        SetWindowLongPtr(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
        ShowWindow(window, SW_SHOWNORMAL);
        SetForegroundWindow(window);
        return true;
    }
};

struct Shared {
    int frames, latency;
    float samples[capacity * 2];
};
struct Slot { Effect* effect; bool enabled; };
struct Rack {
    App app;
    std::atomic<std::string*> incoming{};
    std::map<std::string, std::unique_ptr<Effect>> effects;
    std::mutex gate;
    std::condition_variable rendered;
    std::vector<Slot> chain;
    HANDLE request{}, done{};
    HANDLE flushRequest{}, flushed{};
    std::atomic<Effect*> toFlush{};
    Shared* data{};
    std::thread audio;
    std::atomic<bool> stop{};
    Rack() { PluginContextFactory::instance().setPluginContext(&app); }
    ~Rack() {
        if (audio.joinable()) { stop = true; SetEvent(request); audio.join(); }
        if (data) UnmapViewOfFile(data);
        for (auto handle : {request, done, flushRequest, flushed}) if (handle) CloseHandle(handle);
    }
    bool start(std::wstring name) {
        auto mapping = OpenFileMapping(FILE_MAP_ALL_ACCESS, FALSE, name.c_str());
        request = OpenEvent(SYNCHRONIZE | EVENT_MODIFY_STATE, FALSE, (name+L"in").c_str());
        done = OpenEvent(EVENT_MODIFY_STATE, FALSE, (name+L"out").c_str());
        data = static_cast<Shared*>(MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, sizeof(Shared)));
        if (mapping) CloseHandle(mapping);
        flushRequest = CreateEvent(nullptr, FALSE, FALSE, nullptr);
        flushed = CreateEvent(nullptr, FALSE, FALSE, nullptr);
        if (!data || !request || !done || !flushRequest || !flushed) return false;
        audio = std::thread([this] {
            DWORD index = 0;
            auto task = AvSetMmThreadCharacteristics(L"Pro Audio", &index);
            HANDLE events[]{request, flushRequest};
            for (;;) {
                auto result = WaitForMultipleObjects(2, events, FALSE, INFINITE);
                if (stop || result == WAIT_FAILED) break;
                if (result == WAIT_OBJECT_0 + 1) {
                    auto effect = toFlush.load();
                    float silence[2]{};
                    if (effect->pending) effect->render(silence, 1, false, true);
                    SetEvent(flushed);
                    continue;
                }
                int frames = std::clamp(data->frames, 0, capacity);
                {
                    std::lock_guard lock(gate);
                    int latency = 0;
                    for (auto slot : chain) {
                        for (int i = 0; i < frames; i += block)
                            slot.effect->render(data->samples + 2*i, std::min(frames-i, block), slot.enabled);
                        if (slot.enabled) latency += std::min(480000u, slot.effect->latency.load());
                    }
                    data->latency = latency;
                }
                SetEvent(done);
                rendered.notify_one();
            }
            if (task) AvRevertMmThreadCharacteristics(task);
        });
        return true;
    }
    std::string command(const Fields& args) {
        const auto& op = args.at(0);
        if (op == "fade") {
            std::unique_lock lock(gate);
            for (size_t i = 1; i < args.size(); ++i)
                for (auto& slot : chain)
                    if (slot.effect == effects.at(args[i]).get()) slot.enabled = false;
            // Only the command thread waits. Paused streams have no callbacks.
            rendered.wait_for(lock, std::chrono::milliseconds(60), [this] {
                for (auto slot : chain) if (!slot.enabled && slot.effect->mix > 0) return false;
                return true;
            });
            return "ok";
        }
        if (op == "order") {
            std::vector<Slot> next;
            for (size_t i = 1; i < args.size(); ++i)
                next.push_back({effects.at(args[i].substr(1)).get(), args[i][0] == '+'});
            std::lock_guard lock(gate);
            chain.swap(next);
            return "ok";
        }
        const auto& id = args.at(1);
        if (op == "load" || op == "scan") {
            std::string error;
            const auto& path = args.at(2);
            Module::Ptr module;
            for (auto& pair : effects)
                if (pair.second->module->getPath() == path) module = pair.second->module;
            if (!module) module = Module::create(path, error);
            if (!module) return "error";
            auto& factory = module->getFactory();
            factory.setHostContext(&app);
            std::string list = "scan";
            for (auto& info : factory.classInfos()) {
                auto category = info.subCategoriesString();
                if (info.category() != kVstAudioEffectClass || category.find("Instrument") != std::string::npos ||
                    category.find("Generator") != std::string::npos) continue;
                if (op == "scan")
                    list += "\t" + info.ID().toString() + "\t" + clean(info.name()) + "\t" + clean(info.vendor());
                else if (info.ID().toString() == args.at(3) && !effects.count(id)) {
                    auto effect = std::make_unique<Effect>(module, info);
                    if (!effect->setup(args)) return "error";
                    effects.emplace(id, std::move(effect));
                    return "ok";
                }
            }
            return op == "scan" ? list : "error";
        }
        Effect& effect = *effects.at(id);
        if (op == "drop") {
            {
                std::lock_guard lock(gate);
                for (auto slot : chain) if (slot.effect == &effect) return "error";
            }
            effects.erase(id);
            return "ok";
        }
        if (op == "editor") return effect.open() ? "ok" : effect.parameters();
        if (op == "params") return effect.parameters();
        if (op == "save") {
            // Some processors apply state and edits only on the next audio callback.
            if (effect.pending) {
                toFlush = &effect;
                SetEvent(flushRequest);
                WaitForSingleObject(flushed, INFINITE);
            }
            return effect.snapshot();
        }
        if (op == "set" && effect.controller) {
            auto pid = std::stoul(args.at(2));
            auto v = std::clamp(std::stod(args.at(3)), 0., 1.);
            effect.controller->setParamNormalized(pid, v);
            effect.performEdit(pid, v);
            return "ok";
        }
        return "error";
    }
    // Thread messages are discarded by the modal loops used to move and resize editors.
    static LRESULT CALLBACK dispatch(HWND window, UINT msg, WPARAM w, LPARAM l) {
        auto self = reinterpret_cast<Rack*>(GetWindowLongPtr(window, GWLP_USERDATA));
        if (self && msg == WM_APP) {
            std::unique_ptr<std::string> line(self->incoming.exchange(nullptr));
            if (!line) return 0;
            std::istringstream input(*line);
            Fields args;
            for (std::string value; std::getline(input, value, '\t');) args.push_back(value);
            std::string reply = "error";
            try { reply = self->command(args); } catch (const std::exception&) {}
            std::cout << "LC:" << reply << std::endl;
            return 0;
        }
        return DefWindowProc(window, msg, w, l);
    }
};

int wmain(int argc, wchar_t** argv) {
    SetErrorMode(SEM_NOGPFAULTERRORBOX | SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX);
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if (argc != 2 || FAILED(OleInitialize(nullptr))) return 1;
    WNDCLASS wc{};
    wc.lpfnWndProc = Effect::editor;
    wc.lpszClassName = L"LiveChangerEditor";
    wc.hInstance = GetModuleHandle(nullptr);
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    RegisterClass(&wc);
    {
        Rack rack;
        if (std::wstring(argv[1]) != L"scan" && !rack.start(argv[1])) return 2;
        wc.lpfnWndProc = Rack::dispatch;
        wc.lpszClassName = L"LiveChangerCommands";
        RegisterClass(&wc);
        HWND target = CreateWindow(wc.lpszClassName, nullptr, 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, wc.hInstance, nullptr);
        if (!target) return 2;
        SetWindowLongPtr(target, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(&rack));
        auto timer = SetTimer(nullptr, 0, 40, nullptr);
        auto tid = GetCurrentThreadId();
        MSG msg{};
        std::thread reader([tid, target, &rack] {
            std::string line;
            while (std::getline(std::cin, line)) {
                if (line == "quit") { PostThreadMessage(tid, WM_QUIT, 0, 0); return; }
                if (rack.incoming.exchange(new std::string(std::move(line))) ||
                    !PostMessage(target, WM_APP, 0, 0)) ExitProcess(3);
            }
            // Parent exited without completing the normal shutdown handshake.
            ExitProcess(0);
        });
        std::cout << "LC:ready" << std::endl;
        while (GetMessage(&msg, nullptr, 0, 0) > 0) {
            if (!msg.hwnd && msg.message == WM_TIMER && msg.wParam == timer) {
                for (auto& pair : rack.effects) pair.second->update();
            } else {
                TranslateMessage(&msg);
                DispatchMessage(&msg);
            }
        }
        reader.join();
        DestroyWindow(target);
    }
    OleUninitialize();
    return 0;
}
