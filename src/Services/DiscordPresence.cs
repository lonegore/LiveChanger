using System.Buffers.Binary;
using System.IO.Pipes;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;

namespace LiveChanger;

// Only the desktop client's local RPC pipe is used. No account or bot credentials.
internal sealed class DiscordPresence(string pipePrefix = "discord-ipc-")
{
    private const string ApplicationId = "1583523423668277370";
    private static readonly JsonSerializerOptions Json = new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
    private Channel<DiscordActivity>? updates;
    private Task? worker;
    private DiscordActivity? last;
    private long nextUpdate;
    private long keepUntil;
    private volatile string status = "idle";
    internal string Status => updates == null ? "idle" : status;

    internal void Clear()
    {
        updates?.Writer.TryComplete();
        updates = null;
        last = null;
        keepUntil = 0;
        nextUpdate = 0;
    }

    // Keep the same RPC connection while the next track's title and clock arrive separately.
    internal void Follow(DiscordActivity? activity, long now)
    {
        if (activity == null)
        {
            if (now >= keepUntil) Clear();
            return;
        }
        keepUntil = now + 5000;
        if (worker is { IsCompleted: true })
        {
            worker = null;
            if (updates != null)
            {
                last = null;
                nextUpdate = now + (status == "offline" ? 15000 : 3000);
            }
        }
        if (now < nextUpdate || activity.SameAs(last)) return;
        if (worker == null)
        {
            var queue = Channel.CreateBounded<DiscordActivity>(new BoundedChannelOptions(1)
            {
                FullMode = BoundedChannelFullMode.DropOldest
            });
            updates = queue;
            status = "connecting";
            worker = Task.Run(() => RunAsync(queue.Reader));
        }
        if (updates?.Writer.TryWrite(activity) != true) return;
        last = activity;
        nextUpdate = now + 2000;
    }

    private async Task RunAsync(ChannelReader<DiscordActivity> queue)
    {
        try
        {
            for (int i = 0; i < 10 && !queue.Completion.IsCompleted; i++)
            {
                using var pipe = new NamedPipeClientStream(".", pipePrefix + i, PipeDirection.InOut,
                    PipeOptions.Asynchronous, TokenImpersonationLevel.Anonymous);
                try { await pipe.ConnectAsync(40).ConfigureAwait(false); }
                catch (Exception ex) when (ex is TimeoutException or UnauthorizedAccessException or IOException) { continue; }
                await SessionAsync(pipe, queue).ConfigureAwait(false);
                return;
            }
            status = "offline";
        }
        catch (Exception ex) when (ex is IOException or TimeoutException or OperationCanceledException or
            JsonException or InvalidOperationException or UnauthorizedAccessException or InvalidDataException)
        {
            status = "error";
        }
    }

    private async Task SessionAsync(Stream pipe, ChannelReader<DiscordActivity> queue)
    {
        await WriteAsync(pipe, 0, JsonSerializer.SerializeToUtf8Bytes(new { v = 1, client_id = ApplicationId })).ConfigureAwait(false);
        var incoming = ReadAsync(pipe);
        var changed = queue.WaitToReadAsync().AsTask();
        bool ready = false;
        string? pending = null;
        DiscordActivity? retry = null;
        while (true)
        {
            if (!ready || pending != null)
                await incoming.WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false);
            else
                await Task.WhenAny(incoming, changed).ConfigureAwait(false);
            if (incoming.IsCompleted)
            {
                var (op, bytes) = await incoming.ConfigureAwait(false);
                if (op == 3) await WriteAsync(pipe, 4, bytes).ConfigureAwait(false);
                else if (op == 1)
                {
                    using var document = JsonDocument.Parse(bytes);
                    var message = document.RootElement;
                    string? evt = message.TryGetProperty("evt", out var name) ? name.GetString() : null;
                    if (evt == "ERROR")
                    {
                        if (retry == null || !message.TryGetProperty("nonce", out var failed) ||
                            failed.GetString() != pending) throw new InvalidDataException();
                        // Keep the text and clock if Discord rejects an external image or link.
                        pending = Guid.NewGuid().ToString("N");
                        if (!changed.IsCompleted) await SetActivityAsync(pipe, retry, pending, textOnly: true).ConfigureAwait(false);
                        else pending = null;
                        retry = null;
                    }
                    if (evt == "READY") ready = true;
                    if (pending != null && message.TryGetProperty("nonce", out var nonce) && nonce.GetString() == pending)
                    {
                        status = retry == null ? "active" : retry.Url == null ? "project" : "linked";
                        pending = null;
                        retry = null;
                    }
                }
                else if (op != 4) throw new InvalidDataException();
                incoming = ReadAsync(pipe);
            }
            if (!ready || pending != null || !changed.IsCompleted) continue;
            // A completed writer can still contain a song queued just before opt-out.
            queue.TryRead(out var song);
            bool clear = queue.Completion.IsCompleted;
            pending = Guid.NewGuid().ToString("N");
            await SetActivityAsync(pipe, clear ? null : song, pending).ConfigureAwait(false);
            if (clear) return;
            retry = song;
            changed = queue.WaitToReadAsync().AsTask();
        }
    }

    private static Task SetActivityAsync(Stream pipe, DiscordActivity? song, string nonce, bool textOnly = false)
    {
        var data = new { cmd = "SET_ACTIVITY", args = new { pid = Environment.ProcessId, activity = song?.Payload(textOnly) }, nonce };
        return WriteAsync(pipe, 1, JsonSerializer.SerializeToUtf8Bytes(data, song == null ? null : Json));
    }

    private static async Task<(int Op, byte[] Data)> ReadAsync(Stream pipe)
    {
        var header = new byte[8];
        await pipe.ReadExactlyAsync(header).ConfigureAwait(false);
        int size = BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(4));
        if (size is < 0 or > 65536) throw new InvalidDataException();
        var bytes = new byte[size];
        await pipe.ReadExactlyAsync(bytes).ConfigureAwait(false);
        return (BinaryPrimitives.ReadInt32LittleEndian(header), bytes);
    }

    private static async Task WriteAsync(Stream pipe, int op, byte[] data)
    {
        var frame = new byte[8 + data.Length];
        BinaryPrimitives.WriteInt32LittleEndian(frame, op);
        BinaryPrimitives.WriteInt32LittleEndian(frame.AsSpan(4), data.Length);
        data.CopyTo(frame, 8);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        await pipe.WriteAsync(frame, timeout.Token).ConfigureAwait(false);
    }
}
