# Audio Practice Kit

包含可离线使用的多轨练习播放器 Soundcheck、混音脚本和单文件打包工具。用现成的分轨控制人声、乐队、节奏吉他和独奏，慢练时保持音高。网页端只在本机解码音频，不向服务器发送文件。

## 打开播放器

下载仓库并解压，用近期版本的 Chrome 打开 `index.html`。空白播放器可以单独当作 4/4 拍节拍器。点右上角「导入音轨」有两种用法。

- **练习包**包含波形、分轨、实测拍点和段落信息。选择本机的 `.practice` 文件后点「载入练习」。
- **手动导入**适合第一拍在文件开头、速度恒定的音频。各轨需要从同一时刻开始。填写原速 BPM。只有一个伴奏文件时，把它放在「乐队」一栏即可。播放器可以独立控制已有声部，无法从一条混音中分离乐器。

用速度滑杆在 25% 至 150% 之间变速。调性开关独立控制移调，手动导入时可以切换原调和升半音。点击波形定位，点击段落名跳转。打开循环后，切换段落会同时更新循环范围。预备拍可以独立于持续节拍器使用，音量由同一个滑杆控制。

| 操作 | 快捷键 |
| --- | --- |
| 播放或暂停 | 空格 |
| 后退或前进一小节 | ← / → |
| 上一段或下一段 | Shift + ← / → |
| 减速或加速 5% | − / + |
| 标记起点、终点 | A / B |
| 循环当前段落或选区 | L |
| 清除循环点 | Esc |
| 开关节拍器 | M |
| 开关节奏吉他 | G |

## 打包与测试

播放器没有前端构建依赖。运行以下命令可生成不带音频的单文件网页，并执行时钟和循环测试。

```sh
python3 tools/pack.py
node --test test/transport.test.js
```

如果需要通过 HTTP 测试，可在项目目录执行 `python3 -m http.server 8000 --bind 127.0.0.1`，然后访问 `http://localhost:8000`。音频处理依赖 AudioWorklet，远程部署需要 HTTPS。

## 从本地分轨生成练习包

先把 [示例配置](examples/rehearsal.json) 复制到本机的 `local/session.json`，并将音频文件放在配置所在目录。示例只提供参数，不含录音。每个项目使用自己的配置，播放器源代码可以共用。混音需要 Python 3、NumPy 和带 libmp3lame 的 FFmpeg。离线导出 MP3 时，如果要移调，还需要 Rubber Band 3 或更新版本的命令行工具。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install numpy
.venv/bin/python tools/mix.py local/session.json --out build/session
python3 tools/pack.py --session build/session --out dist --name Rehearsal
sh tools/export.sh build/session dist Rehearsal 0
```

`dist/Rehearsal.html` 是带音频的独立网页，`dist/Rehearsal.practice` 可以导入空白播放器。最后一条命令导出两个 MP3。文件名带 `practice` 的版本静音节奏吉他，带 `no-guitar` 的版本同时静音独奏。最后一个参数是移调的半音数，0 保持原调，1 升高半音。

### 配置字段

| 字段 | 用法 |
| --- | --- |
| `title`、`artist` | 界面显示的曲名和演奏者 |
| `bpm`、`bars` | 原速和剪辑后的小节总数，按 4/4 拍计算 |
| `tracks` | 从 `band`、`voice`、`rhythm`、`solo` 中任选非空组合。每组可列出多个文件。文件路径相对于配置文件，短轨在末尾补静音 |
| `file`、`gain`、`highpass`、`room` | 单轨文件名、线性增益、高通截止频率（Hz）、早期反射强度。只有文件名必填 |
| `sections` | 按顺序填写从 1 开始的小节号和名称。可选 `pickup: 1` 让段落提前一拍进入，循环仍保留整小节长度 |
| `pitch` | `semitones` 指定移调半音数（−12 到 +12），`initial` 决定是否默认移调。可用 `original`、`target` 自定义两个按钮的标签 |
| `start`、`fade` | 跳过录音开头的秒数、末尾淡出时长（秒） |
| `cut` | 可选剪辑点。用 `at` 指定原始文件中的秒数，`bars` 指定去掉的小节数，`crossfade` 指定交叉淡化时长（秒） |
| `anchors` | 可选拍点微调。每组按“小节号、偏移毫秒”填写，例如 `[[5, 12], [9, -8]]`。中间按线性插值校正，首尾偏移为零 |
| `notes`、`sources` | 说明段落列表和可选来源列表。每条来源由名称和 HTTPS 链接组成 |

`local/`、`build/` 和 `dist/` 已在忽略清单中。带音频的 HTML 会直接嵌入全部音轨。要静态托管空白播放器，只需发布 `index.html`、`src/` 和 `vendor/`。

## 音频引擎

网页使用 [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) 1.3.2 的 Web Audio 版本。随附版本将 worklet 模块地址改为 data URL，以便 Chrome 从本地文件载入。第三方 MIT 许可见 [Stretch](vendor/STRETCH-LICENSE.txt) 和 [Linear](vendor/LINEAR-LICENSE.txt)。
