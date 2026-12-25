[← LiveChanger](../README.md) · [Русский](performance.ru.md)

# How much video memory does the player use?

In our test, the LiveChanger **1.9.0** player used **74% less video memory in Marble** and **68% less in Liquid Glass** than version 1.8.4. The background animation kept the same frame rate.

![From 1.8.4 to 1.9.0, video memory usage fell from 468 to 122 MiB in Marble and from 443 to 144 MiB in Liquid Glass.](player-vram.svg)

Shorter bars mean the player uses less video memory. An embedded music site and plug-ins can use additional memory.

<details>
<summary>How we compared the versions</summary>

Both versions showed the same large, centered artwork and the Banded agate pattern in an unfocused 1310 × 776 window. Both updated the background about 30 times per second. The progress bar moved and lyrics stayed hidden. We used test artwork and simulated playback without a music site, audio output or plug-ins.

For each style, we took the median of three runs. At the end of each nine-second measurement, we summed the dedicated video memory of the test app and its six WebView2 processes. Results can vary with hardware and window size.

Windows 10 Pro · Ryzen 7 5800X3D · GeForce RTX 5080 · WebView2 136

</details>
