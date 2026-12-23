namespace LiveChanger;

// One budget per logical stream. Play() can succeed before WASAPI reports
// an error from its render thread, so a successful open alone cannot reset it.
internal sealed class AudioRetry
{
    private static readonly int[] Delays = [0, 500, 1000, 2000, 4000, 8000];
    private int attempts;
    private long? due, connected;
    private bool busy;

    public bool Exhausted { get; private set; }
    public bool Pending => busy || due != null;

    public void Wake(long now)
    {
        if (Exhausted || attempts == Delays.Length) attempts = 0;
        Exhausted = false;
        due = now;
    }

    public bool TryBegin(long now, bool failed)
    {
        if (busy || Exhausted || (!failed && due == null)) return false;
        if (connected is long since && now - since >= 10000) attempts = 0;
        connected = null;
        if (attempts >= Delays.Length)
        {
            due = null;
            Exhausted = true;
            return false;
        }
        due ??= now + Delays[attempts];
        if (now < due) return false;
        due = null;
        attempts++;
        busy = true;
        return true;
    }

    public void Complete(long now, bool success)
    {
        busy = false;
        if (success) connected = now;
    }
}
