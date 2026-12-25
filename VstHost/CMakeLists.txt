cmake_minimum_required(VERSION 3.25)
project(LiveChangerVstHost LANGUAGES CXX)
set(SMTG_ENABLE_VSTGUI_SUPPORT OFF)
set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF)
set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES ${TEST_PLUGIN})
set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "" FORCE)
set(SMTG_RUN_VST_VALIDATOR OFF CACHE BOOL "" FORCE)
set(SMTG_USE_STATIC_CRT ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY MultiThreaded)
add_subdirectory("${SDK}" sdk EXCLUDE_FROM_ALL)
set(source "${SDK}/public.sdk/source")
add_executable(LiveChanger.VstHost host.cpp
    "${source}/common/memorystream.cpp"
    "${source}/vst/hosting/module_win32.cpp"
    "${source}/vst/hosting/plugprovider.cpp")
target_compile_features(LiveChanger.VstHost PRIVATE cxx_std_17)
target_compile_definitions(LiveChanger.VstHost PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN RELEASE)
target_compile_options(LiveChanger.VstHost PRIVATE /utf-8 /EHsc)
target_link_libraries(LiveChanger.VstHost PRIVATE sdk_hosting avrt crypt32)
