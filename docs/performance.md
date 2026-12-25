# LiveChanger · Performance / Производительность

[English](#english) · [Русский](#русский)

## English

### Player interface

We ran the same offline test against the 1.8.4 and 1.9.0 source trees. The player showed a moving progress bar and a clock, with a generated gradient in place of artwork. Background motion was on, the animation limit was 90 FPS, and there was no pointer input during measurement. Both versions ran in a 1262 × 741 WebView2 window without a music site, audio output or plug-ins.

Each cell shows **1.8.4 → 1.9.0**, using the median of three runs per version. We waited 4.55 seconds after switching styles, then measured for 9 seconds. For the last row, we switched back to Marble, covered the window completely and measured the first 4 seconds.

| Player view | UI FPS | CPU | GPU | RAM (MiB) | VRAM (MiB) |
|---|---:|---:|---:|---:|---:|
| Marble · Banded agate | 30 → 30 | 0.92% → 0.89% | 2.37% → 2.32% | 224.7 → 223.5 | 498.2 → 142.0 |
| Liquid Glass · Banded agate | 30 → 30 | 1.36% → 1.01% | 2.66% → 2.61% | 260.7 → 241.8 | 414.2 → 152.6 |
| Marble · Bismuth crystals | 60 → 30 | 1.97% → 1.06% | 5.43% → 2.53% | 260.9 → 245.9 | 442.5 → 151.5 |
| Fully covered | 0 → 0 | 0.14% → 0.14% | 0.01% → 0.01% | 231.1 → 235.6 | 166.9 → 132.9 |

When the player stays visible, the animated cover background targets 30 FPS even if another window has focus. A lower user limit still applies. Bismuth crystals can return to 60 FPS on pointer movement. Both versions stopped drawing when fully covered.

CPU is a share of the total capacity of 16 logical processors. GPU is the busiest GPU engine. We included the test app and six WebView2 processes. RAM is the sum of their private working sets and VRAM is dedicated GPU memory, both sampled at the end of each run.

Test PC: Windows 10 Pro 19045, Ryzen 7 5800X3D, GeForce RTX 5080, WebView2 136.0.3240.76.

### Large cover without focus

In a separate 9.1-second offline test of 1.9.0, the player had a 386 px cover centered in a 1310 × 776 window, with lyrics hidden. We simulated playback at 0.90× and sent position updates every 200 ms. The test app and six WebView2 processes used **0.89% CPU, 0.89% GPU, 229.3 MiB of RAM and 122.0 MiB of VRAM**. The test excluded the music site and audio processing.

The background updated **29.9 times per second** with the window out of focus. The median interval between updates was 32 ms, the 95th percentile was 36 ms and the longest interval was 38 ms. We measured animation updates inside WebView2.

### Comparing desktop apps

We also observed two apps playing side by side on the same PC before the last change to the player background. Both windows measured 1280 × 800. LiveChanger 1.9.0 Lite showed the official Yandex Music site in **Services**, with speed processing at 0.90×, Marble, My Vibe colors and no VST3 effects. The other window was Yandex Music for Windows 5.131.0.

| App | Processes | CPU | GPU | RAM (MiB) |
|---|---:|---:|---:|---:|
| LiveChanger with Yandex Music | 16 | 1.11% | 1.26% | 535.6 |
| Yandex Music for Windows | 7 | 1.04% | 0.72% | 561.3 |

The table shows medians for 10 of 12 paired five-second intervals. At both ends of each included interval, Windows reported playback in both apps, both windows and the embedded site were visible, and the processes in each tree were the same. We excluded two intervals when the window state changed.

In this session LiveChanger used less RAM in 9 of 10 intervals. Yandex Music had lower median CPU and GPU usage. RAM ranged from 475.9 to 569.6 MiB for LiveChanger and from 548.1 to 596.4 MiB for Yandex Music. We did not match tracks or speed processing. The page, effects and window visibility can all change the results.

The LiveChanger total includes the embedded site (median 279.6 MiB) and the player interface in WebView2 (182.4 MiB). The main process alone used 72.0 MiB. We calculated each median independently, so the components may not add up to the total.

Task Manager can list some WebView2 processes separately. The [measurement script](../scripts/measure-resources.ps1) counts the entire process tree for each app, including browsers and plug-in hosts. `PrivateMiB` is the tree’s memory; `RootMiB` is just the main process. A blank GPU field means no matching counter was available.

To repeat the comparison, start both apps, choose the same track and playback settings, and match the window sizes and visibility. Let both apps warm up. In PowerShell, run this from the repository root, replacing `1234` with the other app’s main process ID from Task Manager:

```powershell
.\scripts\measure-resources.ps1 -CompareId 1234 -Samples 12 -Interval 5 | Format-Table -AutoSize
```

Compare the same intervals with `Stable = True` for both apps. This flag checks only the process list. Check playback and window visibility separately, including the **Services** tab. For background use, repeat with both windows minimized.

## Русский

### Интерфейс плеера

Для версий 1.8.4 и 1.9.0 мы запустили один и тот же автономный тест на исходниках каждой версии. В плеере двигалась шкала трека, обновлялся счётчик времени, а цвета фона задавал градиент вместо обложки. Движение фона включено, лимит анимаций — 90 FPS. Во время замера мышь не двигалась. Размер окна WebView2 — 1262 × 741. Музыкальный сайт, аудиовывод и плагины в этом тесте не запускались.

В каждой ячейке — медианы трёх запусков каждой версии: **1.8.4 → 1.9.0**. После смены оформления мы ждали 4,55 секунды и измеряли нагрузку в течение 9 секунд. Для последней строки вернулись в Marble, полностью перекрыли окно и измерили нагрузку за первые 4 секунды.

| Вид плеера | FPS интерфейса | CPU | GPU | ОЗУ (МиБ) | Видеопамять (МиБ) |
|---|---:|---:|---:|---:|---:|
| Marble · Слоистый агат | 30 → 30 | 0,92% → 0,89% | 2,37% → 2,32% | 224,7 → 223,5 | 498,2 → 142,0 |
| Liquid Glass · Слоистый агат | 30 → 30 | 1,36% → 1,01% | 2,66% → 2,61% | 260,7 → 241,8 | 414,2 → 152,6 |
| Marble · Кристаллы висмута | 60 → 30 | 1,97% → 1,06% | 5,43% → 2,53% | 260,9 → 245,9 | 442,5 → 151,5 |
| Окно полностью перекрыто | 0 → 0 | 0,14% → 0,14% | 0,01% → 0,01% | 231,1 → 235,6 | 166,9 → 132,9 |

Пока плеер виден, анимированный фон с цветами обложки рассчитан на 30 FPS, даже если активно другое окно. Если в настройках выбран меньший лимит, он сохраняется. При движении курсора частота отрисовки кристаллов висмута может вернуться к 60 FPS. При полном перекрытии окна обе версии остановили отрисовку.

CPU — доля общей мощности 16 логических процессоров. GPU — загрузка самого занятого движка видеокарты. Мы учитывали тестовое приложение и шесть процессов WebView2. ОЗУ — сумма частных рабочих наборов этих процессов, видеопамять — объём выделенной памяти видеокарты. Оба показателя снимали в конце каждого замера.

Тестовый ПК: Windows 10 Pro 19045, Ryzen 7 5800X3D, GeForce RTX 5080, WebView2 136.0.3240.76.

### Крупная обложка в окне без фокуса

В отдельном автономном тесте 1.9.0 длительностью 9,1 секунды по центру окна 1310 × 776 была обложка размером 386 пикселей. Текст песни был скрыт. Мы имитировали воспроизведение на скорости 0,90× и передавали позицию каждые 200 мс. Тестовое приложение и шесть процессов WebView2 использовали **0,89% CPU, 0,89% GPU, 229,3 МиБ ОЗУ и 122,0 МиБ видеопамяти**. Музыкальный сайт и обработка звука в этом тесте не запускались.

В окне без фокуса фон обновлялся **29,9 раза в секунду**. Медианный интервал между обновлениями — 32 мс, у 95% интервалов длительность не превышала 36 мс, максимальная — 38 мс. Мы измеряли обновления анимации внутри WebView2.

### Сравнение настольных приложений

До последнего изменения фона плеера мы измерили на том же ПК нагрузку при одновременном воспроизведении в двух видимых окнах размером 1280 × 800. В LiveChanger 1.9.0 Lite на вкладке **«Сервисы»** был открыт официальный сайт Яндекс Музыки. Работала обработка на скорости 0,90×, были включены Marble и цвета «Моей волны». Эффекты VST3 отключены. Во втором окне работала Яндекс Музыка для Windows 5.131.0.

| Приложение | Процессы | CPU | GPU | ОЗУ (МиБ) |
|---|---:|---:|---:|---:|
| LiveChanger с Яндекс Музыкой | 16 | 1,11% | 1,26% | 535,6 |
| Яндекс Музыка для Windows | 7 | 1,04% | 0,72% | 561,3 |

В таблице — медианы 10 из 12 парных замеров по пять секунд. В начале и конце каждого учтённого интервала Windows показывала воспроизведение в обоих приложениях, оба окна и встроенный сайт были видны, а состав процессов каждого приложения совпадал. Два интервала исключили из-за смены состояния окон.

В этом сеансе LiveChanger занимал меньше ОЗУ в 9 из 10 интервалов. У Яндекс Музыки были ниже медианные значения нагрузки на CPU и GPU. Расход ОЗУ у LiveChanger менялся от 475,9 до 569,6 МиБ, у Яндекс Музыки — от 548,1 до 596,4 МиБ. Одинаковые треки и настройки скорости не подбирали. На результат влияют открытая страница, эффекты и видимость окна.

В общий расход ОЗУ LiveChanger входят встроенный сайт (по медиане 279,6 МиБ) и интерфейс плеера в WebView2 (182,4 МиБ). Сам основной процесс занимал 72,0 МиБ. Медианы считали отдельно, поэтому их сумма может отличаться от общего значения.

Диспетчер задач может показывать часть процессов WebView2 отдельно. [Скрипт измерения](../scripts/measure-resources.ps1) учитывает всё дерево процессов каждого приложения, включая браузеры и хосты плагинов. `PrivateMiB` — память всего дерева, `RootMiB` — только основного процесса. Пустое поле GPU означает, что подходящий счётчик недоступен.

Чтобы повторить сравнение, открой оба приложения, выбери одинаковый трек и настройки воспроизведения. Выровняй размеры окон и убедись, что оба видны. Дождись полной загрузки. Открой PowerShell в корне репозитория и подставь вместо `1234` идентификатор основного процесса второго приложения из диспетчера задач:

```powershell
.\scripts\measure-resources.ps1 -CompareId 1234 -Samples 12 -Interval 5 | Format-Table -AutoSize
```

Сравни одни и те же интервалы с `Stable = True` у обоих приложений. Этот признак проверяет только состав процессов. Отдельно проверь воспроизведение и видимость обоих окон и сайта на вкладке **«Сервисы»**. Для оценки работы в фоне повтори замер с обоими свёрнутыми окнами.
