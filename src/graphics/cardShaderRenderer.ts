import type { CardFinishConfig } from "./cardMaterialPreset";
import { downsample, type Pixels } from "./textureGenerator";
import { vertex, contours, expand, soften, fragment } from "./cardShaders";
import type { TiltListener } from "./tiltSensor";
import {
  protectFinish,
  recommendMaterial,
  summarizeImage,
  type ImageSummary,
} from "./portraitGuard";

type Input = {
  image: Pixels;
  finish?: CardFinishConfig;
  imageLabels?: ImageSummary["imageLabels"];
};
function build(gl: WebGL2RenderingContext) {
  const programs: WebGLProgram[] = [],
    textures: WebGLTexture[] = [];
  const fbo = gl.createFramebuffer();
  if (!fbo) throw new Error("Framebuffer unavailable");
  function dispose() {
    gl.useProgram(null);
    gl.deleteFramebuffer(fbo);
    for (const texture of textures) gl.deleteTexture(texture);
    for (const program of programs) gl.deleteProgram(program);
  }
  function program(fragmentSource: string) {
    const p = gl.createProgram();
    if (!p) throw new Error("Program unavailable");
    programs.push(p);
    for (const [type, code] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragmentSource],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("Shader unavailable");
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(p, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(p) ?? "Shader failed");
    return p;
  }
  function texture(square: boolean) {
    const t = gl.createTexture();
    if (!t) throw new Error("Texture unavailable");
    textures.push(t);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, param, gl.CLAMP_TO_EDGE);
    if (square) gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 512, 512);
    return t;
  }
  try {
    const steps = [contours, expand, soften].map(program);
    const screen = program(fragment);
    const cover = texture(false),
      mask = texture(true),
      scratch = texture(true);
    const loc = (name: string) => gl.getUniformLocation(screen, name);
    const tilt = loc("tilt");
    let current: Pixels | undefined,
      summary: ImageSummary = {};
    let x = 0,
      y = 0;
    const draw: TiltListener = (a, b) => {
      x = a;
      y = b;
      gl.uniform2f(tilt, x, y);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    function prepare(image: Pixels) {
      const pixels = downsample(image);
      summary = summarizeImage(pixels);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, cover);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        pixels.width,
        pixels.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels.data,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, 512, 512);
      // Ping-pong cover -> mask -> scratch -> mask. The source sampler defaults to unit zero.
      let src = cover;
      for (const step of steps) {
        const dest = src === mask ? scratch : mask;
        gl.useProgram(step);
        gl.bindTexture(gl.TEXTURE_2D, src);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          dest,
          0,
        );
        if (
          gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE
        )
          throw new Error("Incomplete mask");
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        src = dest;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.useProgram(screen);
      gl.bindTexture(gl.TEXTURE_2D, cover);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mask);
      gl.uniform1i(loc("mask"), 1);
      current = image;
    }
    function update({ image, finish, imageLabels }: Input) {
      if (image !== current) prepare(image);
      const auto = recommendMaterial({ ...summary, imageLabels });
      const f = protectFinish(
        finish ?? auto.defaultFinish,
        auto.portraitDetected,
      );
      const angle = (f.foilAngleDeg * Math.PI) / 180;
      gl.uniform2f(loc("axis"), Math.cos(angle), Math.sin(angle));
      gl.uniform1f(loc("gloss"), f.gloss);
      gl.uniform1f(loc("normalStrength"), f.normalStrength);
      gl.uniform1f(loc("hologram"), f.holoIntensity);
      gl.uniform1i(
        loc("champagne"),
        Number(f.preset === "champagne_foil_emboss"),
      );
      gl.uniform1i(loc("cold"), Number(f.preset === "holo_cold_foil"));
      gl.uniform1i(loc("brushed"), Number(f.preset === "brushed_gilded"));
      gl.uniform1i(loc("satin"), Number(f.preset === "satin_ice_prism"));
      draw(x, y);
      if (gl.getError() !== gl.NO_ERROR) throw new Error("Draw failed");
    }
    function resize() {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      draw(x, y);
    }
    return { dispose, update, draw, resize };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function createCardRenderer(
  canvas: HTMLCanvasElement,
  initial: Input,
  ready: (draw: TiltListener | null) => void,
) {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", {
      antialias: false,
      depth: false,
      premultipliedAlpha: false,
    });
  } catch {
    /* CSS stays visible */
  }
  let resources: ReturnType<typeof build> | undefined,
    input = initial;
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)),
      h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    resources?.resize();
  }
  function lost(event: Event) {
    event.preventDefault();
    resources = undefined;
    ready(null);
  }
  function update(next: Input) {
    input = next;
    try {
      resources?.update(input);
    } catch {
      resources?.dispose();
      resources = undefined;
      ready(null);
    }
  }
  function restore() {
    if (!gl || resources) return;
    try {
      resources = build(gl);
    } catch {
      ready(null);
      return;
    }
    update(input);
    if (resources) ready(resources.draw);
  }
  const observer = gl ? new ResizeObserver(resize) : null;
  if (gl) {
    observer?.observe(canvas);
    window.addEventListener("resize", resize);
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", restore);
    resize();
    restore();
  }
  return {
    update,
    dispose() {
      observer?.disconnect();
      if (!gl) return;
      window.removeEventListener("resize", resize);
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restore);
      resources?.dispose();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
