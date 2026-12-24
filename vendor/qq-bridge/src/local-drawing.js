import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const animeLoraName = 'z-image-anime-v1';
export const ANIME_LORA_FILE = path.join('models', 'loras', animeLoraName + '.safetensors');
export const DRAW_ASPECTS = Object.freeze({
  square: ['768', '768'],
  landscape: ['1152', '640'],
  portrait: ['704', '1056']
});
const selfDesignPrompt = '大肥鱼的成年二次元拟人形象，默认长发是中深的灰调靛蓝紫（dusty indigo，#515B9F），发梢只略微变亮，发丝高光为同色系淡蓝紫；眼睛是清透的蓝色，头顶一根弯曲呆毛，两侧深蓝鲸鳍状耳鳍配白色下缘。按本次要求画自然的人体比例、姿势和服装；用户明确指定配色时以当次要求为准。';
const profiles = {
  sdxs: {
    files: [['--model', 'sdxs-512-tinySDdistilled_Q8_0.gguf']],
    size: ['512', '512'],
    options: ['--steps', '1',
      '--backend', 'vulkan0', '--max-vram', 'vulkan0=3']
  },
  'z-image-turbo': {
    files: [
      ['--diffusion-model', 'z_image_turbo-Q4_K.gguf'],
      ['--llm', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'],
      ['--vae', 'ae.safetensors']
    ],
    size: DRAW_ASPECTS.square,
    options: ['--steps', '8',
      '--backend', 'te=cpu,vae=cpu,diffusion=vulkan0', '--max-vram', 'vulkan0=5']
  }
};
let drawing = false;

export async function drawLocally(settings, prompt, maxBytes, { referencePath, referenceImage, selfDesign, style, aspect, defaultPortrait = false } = {}) {
  if (!path.isAbsolute(settings.installDir ?? '')) {
    throw new Error('请在 socialV2.imageGen.installDir 填写本地画画目录的绝对路径');
  }
  if (referencePath && (settings.model !== 'z-image-turbo' || !path.isAbsolute(referencePath))) {
    throw new Error('自画像需要有效的本机参考图和 Z-Image-Turbo');
  }
  if (referenceImage && (referencePath || settings.model !== 'z-image-turbo' ||
      !Buffer.isBuffer(referenceImage) || referenceImage.length < 24 || referenceImage.toString('hex', 0, 8) !== '89504e470d0a1a0a')) {
    throw new Error('沿用上一张图需要有效的本机 PNG 和 Z-Image-Turbo');
  }
  if ((selfDesign || aspect != null) && settings.model !== 'z-image-turbo') {
    throw new Error('角色重绘和画幅选择需要本机 Z-Image-Turbo');
  }
  if (aspect != null && (typeof aspect !== 'string' || !Object.hasOwn(DRAW_ASPECTS, aspect))) {
    throw new Error('不支持的画幅');
  }
  if (style != null && (style !== 'anime' || settings.model !== 'z-image-turbo')) {
    throw new Error('二次元风格需要本机 Z-Image-Turbo');
  }
  if (/<\s*lora\s*:/iu.test(prompt)) throw new Error('画面描述请使用自然语言，风格由画图工具选择');
  if (drawing) throw new Error('上一张图还在画，等它画完再试');

  drawing = true;
  let temporary;
  try {
    const cwd = settings.installDir;
    const executable = path.join(cwd, 'runtime', 'sd-cli.exe');
    const profile = profiles[settings.model === 'z-image-turbo' ? 'z-image-turbo' : 'sdxs'];
    const modelPaths = profile.files.map(([flag, file]) => [flag, path.join('models', file)]);
    const required = [executable, ...modelPaths.map(([, file]) => path.join(cwd, file))];
    if (referencePath) required.push(referencePath);
    const size = referencePath ? ['640', '896'] : profile.size;
    const [width, height] = referenceImage
      ? (aspect == null ? [referenceImage.readUInt32BE(16), referenceImage.readUInt32BE(20)].map(String) : DRAW_ASPECTS[aspect])
      : defaultPortrait ? ['576', '864'] : (aspect == null ? size : DRAW_ASPECTS[aspect]);
    const styleArgs = style === 'anime' ? ['--lora-model-dir', path.dirname(ANIME_LORA_FILE)] : [];
    const scenePrompt = selfDesign ? selfDesignPrompt + prompt : prompt;
    const renderedPrompt = style === 'anime'
      ? `anime illustrious, ${scenePrompt}<lora:${animeLoraName}:${defaultPortrait ? 0.55 : 0.8}>` : scenePrompt;
    if (style === 'anime') {
      await fs.access(path.join(cwd, ANIME_LORA_FILE)).catch(() => { throw new Error('本机二次元风格权重未安装'); });
    }
    try {
      await Promise.all(required.map((file) => fs.access(file)));
    } catch {
      throw new Error('本地画画程序或模型文件不完整');
    }

    temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'dafiyu-draw-'));
    const output = path.join(temporary, 'drawing.png');
    const promptFile = path.join(temporary, 'prompt.txt');
    const inputFile = referenceImage ? path.join(temporary, 'reference.png') : referencePath;
    if (referenceImage) await fs.writeFile(inputFile, referenceImage);
    const referenceArgs = inputFile ? ['--init-img', inputFile, '--strength', referenceImage ? '0.55' : '0.70'] : [];
    await fs.writeFile(promptFile, renderedPrompt, 'utf8');
    try {
      await run(executable, [
        ...modelPaths.flat(),
        '--prompt-file', promptFile, '--output', output, '--cfg-scale', '1',
        '--width', width, '--height', height, ...referenceArgs, ...styleArgs,
        ...profile.options,
        ...(defaultPortrait ? ['--flash-attn', 'auto,diffusion=off'] : [])
      ], {
        cwd, timeout: defaultPortrait || referenceImage ? 300000 : 135000, maxBuffer: 1024 * 1024, windowsHide: true
      });
    } catch (error) {
      throw new Error(error.killed ? '本地画画超时' : '本地画画程序运行失败', { cause: error });
    }
    if ((await fs.stat(output)).size > maxBytes) throw new Error('画好的图片超过发送大小限制');
    return await fs.readFile(output);
  } finally {
    if (temporary) {
      for (const filename of ['drawing.png', 'prompt.txt', 'reference.png']) {
        await fs.unlink(path.join(temporary, filename)).catch(() => {});
      }
      await fs.rmdir(temporary).catch(() => {});
    }
    drawing = false;
  }
}
