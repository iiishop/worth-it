export const vertex = `#version 300 es
out vec2 uv;
void main(){
 uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(uv*2.-1.,0.,1.);
}`;

const header = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
`;

const pass =
  header +
  `
uniform sampler2D source;
const float px=1./512.;
`;

// FBOs retain top-down image coordinates. Only the screen pass flips Y.
export const contours =
  pass +
  `
float luma(vec3 rgb){return dot(rgb,vec3(.2126,.7152,.0722));}
float sampleL(vec2 p){vec4 c=texture(source,p);return luma(c.rgb)*c.a;}
float sobel(vec2 d){
 vec2 x=vec2(d.x,0.),y=vec2(0.,d.y);
 float a=sampleL(uv-x-y),b=sampleL(uv-y),c=sampleL(uv+x-y);
 float e=sampleL(uv-x),f=sampleL(uv+x);
 float g=sampleL(uv-x+y),h=sampleL(uv+y),i=sampleL(uv+x+y);
 return length(vec2(c-a+2.*(f-e)+i-g,g-a+2.*(h-b)+i-c))*.25;
}
void main(){
 vec4 c=texture(source,uv);
 vec2 d=1./vec2(textureSize(source,0));
 float edge=max(sobel(d*.55),.62*sobel(d*1.35));
 float hi=max(c.r,max(c.g,c.b)),lo=min(c.r,min(c.g,c.b));
 float sat=(hi-lo)/max(.001,hi);
 float l=luma(c.rgb)*c.a;
 vec2 o=max(d,vec2(px))*2.;
 float mean=.25*(sampleL(uv+o)+sampleL(uv-o)+sampleL(uv+vec2(o.x,-o.y))+sampleL(uv+vec2(-o.x,o.y)));
 float peak=smoothstep(.055,.32,l-mean);
 float focus=peak*smoothstep(.54,.92,l)*(.45+.55*smoothstep(.12,.65,sat));
 vec2 q=abs(uv-.5)-vec2(.45,.45);
 float dist=length(max(q,0.))+min(max(q.x,q.y),0.)-.05;
 color=vec4(smoothstep(.09,.43,edge),focus,0.,1.-smoothstep(0.,.025,abs(dist)));
}`;

export const expand =
  pass +
  `
void main(){
 vec4 c=texture(source,uv);
 float total=0.,ridge=0.;
 for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
 float h=texture(source,uv+vec2(x,y)*px).r;
 total+=h;ridge=max(ridge,h);
 }
 color=vec4(mix(total/9.,ridge,.42),c.g,0.,c.a);
}`;

export const soften =
  pass +
  `
void main(){
 vec4 c=texture(source,uv);
 float total=0.;
 for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
 float w=float((3-abs(x))*(3-abs(y)));
 total+=w*texture(source,uv+vec2(x,y)*px*1.65).r;
 }
 color=vec4(c.rg,total/81.,c.a);
}`;

export const fragment =
  header +
  `
uniform sampler2D cover, mask;
uniform vec2 tilt, axis;
uniform float normalStrength, gloss, hologram;
uniform bool champagne, cold, satin, brushed;
float hash(vec2 p){
 vec3 q=fract(p.xyx*.1031);
 q+=dot(q,q.yzx+33.33);
 return fract((q.x+q.y)*q.z);
}
void main(){
 vec2 st=vec2(uv.x,1.-uv.y);
 vec4 base=texture(cover,st);
 vec4 m=texture(mask,st);
 vec2 p=st*2.-1.;
 vec3 L=normalize(vec3(.94*tilt-.6*p-vec2(.24,.31),1.));
 vec3 H=normalize(L+vec3(.36*tilt-.16*p,1.));
 vec2 slope=vec2(dFdx(m.r),-dFdy(m.r));
 vec3 N=normalize(vec3(-slope*normalStrength*3.,1.));
 // First-order B(st - offset), no dependent texture fetch.
 vec2 grad=vec2(dFdx(m.b),-dFdy(m.b));
 float shadow=clamp(m.b-dot(grad,L.xy*1.4)-m.r,0.,1.)*normalStrength;
 float shine=pow(max(dot(N,H),0.),24.);
 float sweep=dot(p-tilt*1.6,axis);
 float pearl=exp(-2.2*sweep*sweep);
 vec3 rainbow=.5+.5*cos(6.28318*(sweep*.68+vec3(0.,.33,.67)));
 vec2 cell=st*512.;
 float grain=hash(floor(cell))-.5;
 float printDot=sin(cell.x*1.7)*sin(cell.y*1.7);
 vec3 light=base.rgb*(1.-.36*shadow+.04*(grain+printDot*.5));
 light+=gloss*(.17*pearl+.12*shine+.78*shine*m.g);
 float ridge=m.r*normalStrength;
 if(champagne||cold||brushed){
 vec3 gold=brushed?vec3(.77,.47,.12):vec3(1.,.83,.55);
 vec3 metal=cold?mix(vec3(.8),rainbow,hologram):mix(gold,vec3(1.),shine);
 light=mix(light,metal*(.52+.48*max(dot(N,L),0.)+.42*shine),ridge);
 light+=rainbow*hologram*(m.g*pearl+ridge*shine);
 }
 if(brushed){
 float stripe=hash(vec2(floor(dot(cell,axis)),.4));
 float band=dot(H.xy,axis);
 light+=vec3(1.,.87,.63)*(.055*stripe+.24*exp(-55.*band*band))*gloss;
 }
 if(satin){
 vec2 pos=cell*.36+tilt*.65;
 float star=step(.969,hash(floor(pos)))*(1.-smoothstep(.0,.35,length(fract(pos)-.5)));
 light+=rainbow*hologram*(pearl*dot(base.rgb,vec3(.25,.55,.2))+star)+.12*m.a;
 }
 light+=m.a*(.07+.09*pearl+.035*dot(tilt,p));
 color=vec4(light,base.a);
}`;
