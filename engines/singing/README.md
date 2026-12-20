# 大肥鱼翻唱引擎

这里提供 Windows 本地翻唱的 Python 源码。独唱默认采用两遍 Seed-VC 推理，按整曲选择音区，并调整短促下滑、长音和人声与伴奏的平衡。检测到多人演唱、分段换调、音域异常或手动移调时，使用兼容流程。仅凭标签和音高无法识别所有合唱。

## 使用前准备

将本目录复制到可写的独立目录，例如 `D:\DafiyuSinging`。安装包中的副本位于 `resources\singing`。请保留已有引擎目录和自定义音色，单独测试新环境。普通聊天不需要这套环境。

1. 使用 Windows x64、Python 3.12 和支持 CUDA 的 NVIDIA 显卡。准备含 rubberband 滤镜的 FFmpeg 与 FFprobe。分轨还要使用 Vulkan。当前实现依赖 GPU。
2. 在自己使用的 qq-bridge 目录准备 `tools\rvc-venv\Scripts\python.exe`。已有环境时先检查依赖，在隔离环境验证后再决定是否替换。
3. 单独取得 [Seed-VC](https://github.com/Plachtaa/seed-vc/tree/51383efd921027683c89e5348211d93ff12ac2a8) 并放入本目录下的 `Seed-VC`。准备下表所列外部资产，遵守各自的许可和使用条件。
4. 在此目录放入有权使用的参考音 `voice.wav`，格式为 44.1 kHz 单声道，建议使用 8–15 秒干净、无伴奏的人声。可选的 `voice-speech.wav`、`voice-color.wav`、`voice-a.wav`、`voice-high.wav` 分别用于第一遍提示、音色匹配和两组补充特征。缺省时复用主参考。换主文件名后，辅助文件也使用相同前缀。

| 位置 | 内容 |
|---|---|
| `tools/audiocpp_cli.exe` | 支持 BS-RoFormer、GGUF 及 Vulkan 的分离程序和配套运行库 |
| `models/sep/` | `bs-roformer-ep368-q8_0.gguf`、`kara2_cuda_fp16.ts`、`foxjoy_cuda_fp16.ts` |
| `models/seed-svc.pth` | Seed-VC 的 44.1 kHz 带基频条件的歌声转换权重 |
| `models/seed-svc.yaml` | 上述权重匹配的配置 |
| `Seed-VC/checkpoints/` | 上游加载器所需的 RMVPE 和 CAMPPlus 缓存 |
| `Seed-VC/checkpoints/hf_cache/` | Whisper Small 和 BigVGAN 44 kHz 128band 512x 的模型缓存 |

推理默认离线。需要预先用上游加载器准备缓存，包含 `lj1995/VoiceConversionWebUI` 的 rmvpe.pt 和 `funasr/campplus` 的 campplus_cn_common.bin。源码包不含这些依赖、私人音色、歌曲和权重。软件不会为你自动安装或下载它们。

## 本地试唱

以下示例供新环境使用。路径按本机位置调整，脚本在可写的引擎目录执行。

```powershell
$bridge = "$HOME\qq-bridge"
$venv = Join-Path $bridge 'tools\rvc-venv'
py -3.12 -m venv $venv
$python = Join-Path $venv 'Scripts\python.exe'
& $python -m pip install torch==2.7.1 torchaudio==2.7.1 --index-url https://download.pytorch.org/whl/cu128
& $python -m pip install -r requirements.txt
& $python -c "import torch; print(torch.cuda.is_available())"
& $python .\cover_rvc_v4.py .\input.wav .\output.mp3 --reference .\voice.wav
```

用自己有权处理的录音替换 input.wav。直接运行时加 `--semitones 2` 可测试手动移调。默认按全曲音域选调，音色和咬字受参考音与源录音影响。已存在的输出文件在使用 `--cache` 时会复用，CLI 独立测试建议换输出名。

## 接入控制中心

将下列字段合并到 qq-bridge 的 `config.json` 中已有的 `socialV2.singing`，保留其他配置。设置后重启 Bridge，在翻唱页面检查缺项。旧配置名 `rvc-v4` 用于选择兼容入口，目录中的 `engine.json` 用于识别这套公开引擎。

```json
{
  "enabled": true,
  "engine": "rvc-v4",
  "installDir": "D:\\DafiyuSinging",
  "reference": "voice.wav",
  "ffmpegDir": "D:\\FFmpeg\\bin",
  "delivery": "voice",
  "onlineMusic": false
}
```

若缺少模型或缓存，检查上述路径、权重版本、Python 依赖和显存。参考音、缓存和本地配置应保存在自己的运行目录中。
