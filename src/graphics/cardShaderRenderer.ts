import type { CardFinishConfig } from "./cardMaterialPreset";
import {
  downsample,
  generateGlossMask,
  generateHoloPattern,
  generateNormalMap,
  type Pixels,
} from "./textureGenerator";
import type { TiltListener } from "./tiltSensor";

// A full-screen triangle needs no vertex buffer.
const vertex = `#version 300 es
out vec2 uv;
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2);
 uv=vec2(p.x,1.-p.y);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform sampler2D cover, normals, varnish, prism;
uniform vec2 tilt, axis;
uniform float gloss, hologram;
uniform bool brushed, spot, embossed;
void main(){
 vec4 base=texture(cover,uv);
 vec3 N=normalize(texture(normals,uv).xyz*255.-128.);
 vec2 p=uv*2.-1.;
 float edge=max(abs(p.x),abs(p.y));
 vec2 bevel=sign(p)*smoothstep(vec2(.94),vec2(1.),abs(p));
 N=normalize(N+vec3(bevel*.32,0.));
 vec3 V=normalize(vec3(.36*tilt-.16*p,1.));
 vec3 L=normalize(vec3(.95*tilt-.65*p-vec2(.24,.31),1.));
 vec3 H=normalize(V+L);
 float mask=texture(varnish,uv).r;
 float polish=spot ? .06+.94*mask : embossed ? .4+.6*mask : 1.;
 float spec=pow(max(dot(N,H),0.),mix(9.,82.,gloss));
 if(brushed){
   float stripe=floor(dot(uv*vec2(textureSize(cover,0)),axis));
   float grain=fract(sin(stripe*17.3)*4375.3);
   float crossLight=dot(H.xy-N.xy,axis);
   spec=exp(-55.*crossLight*crossLight)*(.55+.45*grain)*pow(max(dot(N,H),0.),5.);
 }
 vec2 foil=texture(prism,uv).rg;
 float sweep=dot(p-tilt*1.6,axis);
 vec3 rainbow=.5+.5*cos(6.28318*(sweep*.65+foil.g*.27+vec3(0.,.33,.67)));
 vec3 sheen=rainbow*hologram*(.09+.86*foil.r)*exp(-1.5*sweep*sweep);
 float fresnel=pow(1.-clamp(dot(N,V),0.,1.),2.);
 float rim=smoothstep(.83,1.,edge)*(.055+fresnel+.07*dot(tilt,p));
 vec3 light=base.rgb*(.82+.18*max(dot(N,L),0.));
 light+=vec3(1.,.97,.89)*gloss*polish*spec*.64+sheen+rim;
 color=vec4(light,base.a);
}`;

function build(
  gl: WebGL2RenderingContext,
  image: Pixels,
  finish: CardFinishConfig,
) {
  const program = gl.createProgram();
  if (!program) throw new Error("Program unavailable");
  const textures: WebGLTexture[] = [];
  function dispose() {
    gl.useProgram(null);
    for (const texture of textures) gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
  function attach(type: number, source: string) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Shader unavailable");
    try {
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(shader) ?? "Shader failed");
      gl.attachShader(program!, shader);
    } finally {
      gl.deleteShader(shader);
    }
  }
  const { width, height, data } = image;
  function upload(
    name: string,
    internal: number,
    format: number,
    bytes: Uint8Array | Uint8ClampedArray,
  ) {
    const texture = gl.createTexture();
    if (!texture) throw new Error("Texture unavailable");
    const index = textures.push(texture) - 1;
    gl.activeTexture(gl.TEXTURE0 + index);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    for (const param of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, param, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      internal,
      width,
      height,
      0,
      format,
      gl.UNSIGNED_BYTE,
      bytes,
    );
    gl.uniform1i(gl.getUniformLocation(program!, name), index);
  }
  try {
    attach(gl.VERTEX_SHADER, vertex);
    attach(gl.FRAGMENT_SHADER, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error("Shader link failed");
    gl.useProgram(program);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    upload("cover", gl.RGBA8, gl.RGBA, data);
    upload(
      "normals",
      gl.RGBA8,
      gl.RGBA,
      generateNormalMap(image, finish.normalStrength),
    );
    upload("varnish", gl.R8, gl.RED, generateGlossMask(image));
    upload(
      "prism",
      gl.RG8,
      gl.RG,
      generateHoloPattern(width, height, finish.foilAngleDeg),
    );
    const angle = (finish.foilAngleDeg * Math.PI) / 180;
    gl.uniform2f(
      gl.getUniformLocation(program, "axis"),
      Math.cos(angle),
      Math.sin(angle),
    );
    gl.uniform1f(gl.getUniformLocation(program, "gloss"), finish.gloss);
    gl.uniform1f(
      gl.getUniformLocation(program, "hologram"),
      finish.holoIntensity,
    );
    gl.uniform1i(
      gl.getUniformLocation(program, "brushed"),
      Number(finish.preset === "brushed_metal"),
    );
    gl.uniform1i(
      gl.getUniformLocation(program, "spot"),
      Number(finish.preset === "spot_uv"),
    );
    gl.uniform1i(
      gl.getUniformLocation(program, "embossed"),
      Number(finish.preset === "emboss_normal"),
    );
    const tilt = gl.getUniformLocation(program, "tilt");
    gl.viewport(0, 0, width, height);
    const draw: TiltListener = (x, y) => {
      gl.uniform2f(tilt, x, y);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    draw(0, 0);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Draw failed");
    return { draw, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

// Owns a fresh canvas for its entire lifetime, including context restoration.
export function createCardRenderer(
  canvas: HTMLCanvasElement,
  source: Pixels,
  finish: CardFinishConfig,
  ready: (draw: TiltListener | null) => void,
) {
  const image = downsample(source);
  canvas.width = image.width;
  canvas.height = image.height;
  let gl: WebGL2RenderingContext | null;
  try {
    gl = canvas.getContext("webgl2", {
      antialias: false,
      depth: false,
      premultipliedAlpha: false,
    });
  } catch {
    return () => {};
  }
  let resources: ReturnType<typeof build> | undefined;
  function lost(event: Event) {
    event.preventDefault();
    resources = undefined;
    ready(null);
  }
  function restore() {
    if (!gl || resources) return;
    try {
      resources = build(gl, image, finish);
    } catch {
      ready(null);
      return;
    }
    ready(resources.draw);
  }
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restore);
  restore();
  return () => {
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.removeEventListener("webglcontextrestored", restore);
    resources?.dispose();
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  };
}
