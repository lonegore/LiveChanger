[← README](../README.md) · [← Главная на русском](../README.ru.md)

# LiveChanger 1.8.4 vs 1.9.0

В нашем тесте **LiveChanger 1.9.0** меньше нагружал видеокарту и расходовал меньше видеопамяти. Фон в обеих версиях обновлялся около **30 раз в секунду**. Мы сравнили интерфейс плеера с крупной обложкой, без музыкального сайта и плагинов.

*In our test, **LiveChanger 1.9.0** reduced both GPU usage and video memory use. Both versions updated the background about **30 times per second**. We tested the player with large artwork, without a music site or plug-ins.*

## Видеопамять · Video memory

Плееру потребовалось на **346 МиБ меньше** видеопамяти в Marble и на **299 МиБ меньше** в Liquid Glass.

*The player used **346 MiB less** video memory in Marble and **299 MiB less** in Liquid Glass.*

![Видеопамять / Video memory — Marble: 468 MiB → 122 MiB (−74%); Liquid Glass: 443 MiB → 144 MiB (−68%).](player-vram.svg)

## Нагрузка на видеокарту · GPU usage

При той же частоте кадров нагрузка на видеокарту снизилась более чем вдвое в обоих оформлениях.

*At the same frame rate, GPU usage fell by more than half in both styles.*

![Нагрузка на видеокарту / GPU usage — Marble: 2.44% → 0.91% (−63%); Liquid Glass: 2.61% → 1.29% (−51%).](player-gpu.svg)

## Процессор и оперативная память · CPU and RAM

Здесь разница скромнее. В обеих версиях плеер использовал около 1% мощности процессора. В версии 1.9.0 ему потребовалось 228 МиБ ОЗУ в Marble и 258 МиБ в Liquid Glass.

*The changes here were smaller. CPU usage stayed near 1% in both versions. The 1.9.0 player used 228 MiB of RAM in Marble and 258 MiB in Liquid Glass.*

| Оформление / Style | Версия / Version | CPU | RAM |
|---|---|---:|---:|
| Marble | 1.8.4 | 0.94% | 240 MiB |
| Marble | **1.9.0** | **0.91%** | **228 MiB** |
| Liquid Glass | 1.8.4 | 1.20% | 266 MiB |
| Liquid Glass | **1.9.0** | **1.08%** | **258 MiB** |

<details>
<summary>Как сравнивали версии · How we tested</summary>

**Русский.** В обеих версиях открыли одно и то же окно плеера размером 1310 × 776 с тестовой обложкой по центру и рисунком «Слоистый агат». Окно оставалось без фокуса. Шкала трека двигалась, текст песни был скрыт. Воспроизведение имитировали без вывода звука.

Для каждой версии и каждого оформления взяли медиану трёх девятисекундных замеров. Учитывали тестовое приложение и шесть процессов WebView2. CPU — доля общей мощности процессора, GPU — загрузка самого занятого движка видеокарты. В конце каждого замера суммировали частную оперативную память процессов и выделенную видеопамять. Разницу считали до округления. На другом ПК, с открытым сайтом или с эффектами расход ресурсов может отличаться.

**English.** Both versions showed the same centered test artwork and Banded agate pattern in a 1310 × 776 window without focus. The progress bar moved and lyrics stayed hidden. We simulated playback without audio output.

For each version and style, we took the median of three nine-second measurements covering the test app and six WebView2 processes. CPU is the share of total processor capacity. GPU is the busiest GPU engine. We summed private working sets and dedicated video memory at the end of each run and calculated differences before rounding. Hardware, music sites and effects can change the results.

Windows 10 Pro · Ryzen 7 5800X3D · GeForce RTX 5080 · WebView2 136

</details>
