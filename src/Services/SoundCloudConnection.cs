namespace LiveChanger;

internal sealed record SoundCloudConnection(string Mode = "auto", string Proxy = "")
{
    // Never pass user input verbatim to WebView2's command line. In particular,
    // a proxy list, credentials or another browser switch are not an endpoint.
    internal static string? Endpoint(string? input)
    {
        if (input is not { Length: > 0 and <= 300 } ||
            input.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not ('.' or '-' or ':' or '/' or '[' or ']')) ||
            !Uri.TryCreate(input, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "socks5") ||
            uri.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6) ||
            uri.Port is < 1 or > 65535) return null;

        string authority = input[(uri.Scheme.Length + 3)..];
        if (authority.EndsWith('/')) authority = authority[..^1];
        int colon = authority.LastIndexOf(':');
        if (authority.Contains('/') || colon <= 0 || !authority[(colon + 1)..].All(char.IsAsciiDigit) ||
            colon == authority.Length - 1) return null;
        return FormattableString.Invariant($"{uri.Scheme}://{uri.Host}:{uri.Port}");
    }

    internal SoundCloudConnection? Validated() => Mode switch
    {
        "auto" or "direct" or "builtin" => this with { Proxy = Endpoint(Proxy) ?? "" },
        "proxy" when Endpoint(Proxy) is { } endpoint => this with { Proxy = endpoint },
        _ => null
    };
}
