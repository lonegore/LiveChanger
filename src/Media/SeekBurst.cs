namespace LiveChanger;

// Used on the UI thread. A player can take longer to answer than the gap
// between clicks. Never queue a chain of obsolete positions behind it.
internal sealed class SeekBurst
{
    private TimeSpan position;
    private long deadline;

    public string? FollowUp { get; set; }
    public bool ResetRequested { get; set; }

    public void Request(TimeSpan target)
    {
        position = target;
        deadline = Environment.TickCount64 + 120;
    }

    public async Task<bool> SendAsync(Func<TimeSpan, Task<bool>> seek)
    {
        bool accepted;
        do
        {
            long remaining;
            while ((remaining = deadline - Environment.TickCount64) > 0)
                await Task.Delay((int)remaining);
            deadline = 0;
            accepted = await seek(position);
        }
        while (deadline != 0);
        return accepted;
    }
}
