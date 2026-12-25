[← README](../README.md) · [← Главная на русском](../README.ru.md)

# LiveChanger 1.8.4 vs 1.9.0

В тесте с крупной обложкой плеер **LiveChanger 1.9.0** использовал на **74% меньше видеопамяти в Marble** и на **68% меньше в Liquid Glass**. Нагрузка на видеокарту снизилась более чем вдвое. Обе версии обновляли фон около 30 раз в секунду.

*In our large artwork test, **1.9.0** used **74% less video memory in Marble** and **68% less in Liquid Glass**. GPU usage fell by more than half. Both versions updated the background about 30 times per second.*

| Оформление / Style | Версия / Version | VRAM | GPU | CPU | RAM |
|---|---|---:|---:|---:|---:|
| Marble | 1.8.4 | 468 MiB | 2.44% | 0.94% | 240 MiB |
| Marble | **1.9.0** | **122 MiB** | **0.91%** | **0.91%** | **228 MiB** |
| Liquid Glass | 1.8.4 | 443 MiB | 2.61% | 1.20% | 266 MiB |
| Liquid Glass | **1.9.0** | **144 MiB** | **1.29%** | **1.08%** | **258 MiB** |

**VRAM** — видеопамять · **GPU** — нагрузка на видеокарту · **CPU** — нагрузка на процессор · **RAM** — оперативная память.

Замеряли только интерфейс плеера, без музыкального сайта и плагинов.<br>
*We measured the player interface only, without a music site or plug-ins.*

<details>
<summary>Как сравнивали версии · How we tested</summary>

**Русский.** В обеих версиях открыли одно и то же окно плеера размером 1310 × 776 с тестовой обложкой по центру и рисунком «Слоистый агат». Окно оставалось без фокуса. Шкала трека двигалась, текст песни был скрыт. Воспроизведение имитировали без вывода звука.

Для каждой версии и каждого оформления взяли медиану трёх девятисекундных замеров. Учитывали тестовое приложение и шесть процессов WebView2. CPU — доля общей мощности процессора, GPU — загрузка самого занятого движка видеокарты. В конце каждого замера суммировали частную оперативную память процессов и выделенную видеопамять. Разницу считали до округления. На другом ПК, с открытым сайтом или с эффектами расход ресурсов может отличаться.

**English.** Both versions showed the same centered test artwork and Banded agate pattern in a 1310 × 776 window without focus. The progress bar moved and lyrics stayed hidden. We simulated playback without audio output.

For each version and style, we took the median of three nine-second measurements covering the test app and six WebView2 processes. CPU is the share of total processor capacity. GPU is the busiest GPU engine. We summed private working sets and dedicated video memory at the end of each run and calculated differences before rounding. Hardware, music sites and effects can change the results.

Windows 10 Pro · Ryzen 7 5800X3D · GeForce RTX 5080 · WebView2 136

</details>
