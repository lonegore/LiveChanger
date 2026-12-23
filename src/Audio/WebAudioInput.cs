using System.Runtime.InteropServices;
using NAudio.Wave;

namespace LiveChanger;

// The WebView owns the mapping. Only the audio thread reads PCM, directly
// before rendering, so a busy UI or a hidden page can't delay a packet.
internal sealed class WebAudioInput(VarispeedQueue queue) : IWaveProvider
{
    internal const int Frames = 32768;
    internal const int Bytes = sizeof(int) + Frames * 2 * sizeof(float);
    private readonly object gate = new();
    private readonly float[] scratch = new float[Frames * 2];
    private IntPtr buffer;
    private uint read;

    public WaveFormat WaveFormat => queue.WaveFormat;
    public bool Interrupted { get; set; }
    public uint? WrittenFrames
    {
        get { lock (gate) return buffer == IntPtr.Zero ? null : Written(); }
    }

    // Called before releasing the previous mapping, even during navigation.
    public void Attach(IntPtr address, bool fromLive = false)
    {
        lock (gate)
        {
            buffer = address;
            read = fromLive && address != IntPtr.Zero ? Written() : 0;
        }
    }

    public void DiscardPending()
    {
        lock (gate)
            if (buffer != IntPtr.Zero) read = Written();
    }

    private uint Written()
    {
        uint value = unchecked((uint)Marshal.ReadInt32(buffer));
        Thread.MemoryBarrier();
        return value;
    }

    internal void Pump()
    {
        lock (gate)
        {
            if (buffer == IntPtr.Zero) return;
            uint end = Written();
            uint available = unchecked(end - read);
            if (available == 0) return;
            // A sleeping device can miss a whole ring. Never replay the old
            // contents or use page-supplied values as unchecked offsets.
            if (available > Frames) available = 4096;
            uint start = unchecked(end - available);
            int offset = (int)(start % Frames) * 2;
            int count = (int)available * 2;
            int first = Math.Min(count, scratch.Length - offset);
            var pcm = buffer + sizeof(int);
            Marshal.Copy(pcm + offset * sizeof(float), scratch, 0, first);
            if (first < count) Marshal.Copy(pcm, scratch, first, count - first);
            read = end;
            Thread.MemoryBarrier();
            if (unchecked(Written() - start) > Frames) return;
            var samples = scratch.AsSpan(0, count);
            foreach (ref float sample in samples)
                sample = float.IsFinite(sample) ? Math.Clamp(sample, -1, 1) : 0;
            queue.Append(samples, 1);
        }
    }

    public int Read(Span<byte> buffer)
    {
        Pump();
        return queue.Read(buffer);
    }
}
