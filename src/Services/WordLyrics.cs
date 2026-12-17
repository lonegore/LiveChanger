using YamlDotNet.Core;
using YamlDotNet.Core.Events;
using YamlDotNet.Serialization;
using YamlDotNet.Serialization.NamingConventions;

namespace LiveChanger;

internal sealed record WordTiming(int To, int Start, int End);
internal sealed record WordLine(double Time, string Text, WordTiming[] Words);

internal static class WordLyrics
{
    private sealed class Document
    {
        public Row?[]? Lines { get; set; }
    }

    private class Part
    {
        public string? Text { get; set; }
        public int StartMs { get; set; } = -1;
        public int? EndMs { get; set; }
    }

    private sealed class Row : Part
    {
        public Part?[]? Words { get; set; }
    }

    // Lyrics need only scalars and collections. Never resolve references from a remote file.
    private sealed class LyricsParser(string source) : IParser
    {
        private readonly Parser parser = new(new StringReader(source));
        public ParsingEvent? Current => parser.Current;
        public bool MoveNext()
        {
            bool more = parser.MoveNext();
            if (Current is AnchorAlias or NodeEvent { Tag.IsEmpty: false } or NodeEvent { Anchor.IsEmpty: false })
                throw new YamlException("Unexpected reference or tag in lyrics.");
            return more;
        }
    }

    private static readonly IDeserializer Reader = new DeserializerBuilder()
        .WithNamingConvention(UnderscoredNamingConvention.Instance)
        .IgnoreUnmatchedProperties().WithMaximumRecursion(12).WithDuplicateKeyChecking().Build();

    internal static WordLine[]? Parse(string? source, double duration)
    {
        if (source is not { Length: > 0 and <= 500_000 }) return null;
        try
        {
            if (Reader.Deserialize<Document>(new LyricsParser(source))?.Lines is not { Length: > 0 and <= 2000 } rows)
                return null;
            var result = new WordLine[rows.Length];
            int previous = -1, length = 0;
            for (int i = 0; i < rows.Length; i++)
            {
                var row = rows[i];
                if (row?.Text is not { Length: <= 2000 } text || row.StartMs < previous || row.StartMs < 0 ||
                    row.StartMs > (duration + 2) * 1000 || (length += text.Length) > 100_000) return null;
                previous = row.StartMs;
                int next = i + 1 < rows.Length ? rows[i + 1]?.StartMs ?? -1 : (int)(duration * 1000);
                result[i] = new(row.StartMs / 1000d, text.Trim(), Timings(row, text.Trim(), next));
            }
            return result.Any(line => line.Words.Length > 0) ? result : null;
        }
        catch (Exception ex) when (ex is YamlException or ArgumentException or FormatException or OverflowException)
        {
            return null;
        }
    }

    private static WordTiming[] Timings(Row line, string text, int next)
    {
        if (line.Words is not { Length: > 0 and <= 300 } parts) return [];
        // Backing vocals may start before this line finishes. The player
        // switches rows at the next start, without retiming either voice.
        int cursor = 0, last = line.StartMs;
        var result = new WordTiming[parts.Length];
        for (int i = 0; i < parts.Length; i++)
        {
            var part = parts[i];
            if (part?.Text?.Trim() is not { Length: > 0 } word || part.StartMs < last) return [];
            while (cursor < text.Length && char.IsWhiteSpace(text[cursor])) cursor++;
            if (!text.AsSpan(cursor).StartsWith(word, StringComparison.Ordinal)) return [];
            cursor += word.Length;
            int until = i + 1 < parts.Length ? parts[i + 1]?.StartMs ?? -1 : line.EndMs ?? part.EndMs ?? next;
            int end = part.EndMs ?? until;
            if (end <= part.StartMs || end > until || end > line.EndMs || end > 3_602_000) return [];
            result[i] = new(cursor, part.StartMs, end);
            last = end;
        }
        return cursor == text.Length ? result : [];
    }
}
