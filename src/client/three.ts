// The game in 3D: WebGL2, no library. Same world, same rules: only the drawing. Each scene (ice,
// sea, desert, classic) has its table: surface (painted flat by render.ts, then glossy ice, rippling
// water, matt sand), boards, the opponents' goal and its net, its obstacles and its weather. Base
// units: the rink is W × H whatever its size, world coordinates are divided by the size; x → X,
// y → Z, height → Y (see camera.ts).
import { GHOST, GOAL, H, RESPAWN, TICK_HZ, W } from '../shared/constants';
import { swirl } from '../shared/arena';
import type { Arena, Obstacle } from '../shared/types';
import {
  BH,
  BT,
  CAP,
  camera,
  clip,
  cross,
  look,
  mul,
  norm,
  project,
  sub,
  unproject,
} from './camera';
import type { Camera, M4, V3 } from './camera';
import { CH, rnd } from './util';

/** How far the boards' outer face goes down. */
const LOW = -45;
/** Goal cage: depth behind the goal line, height. */
const ND = 110;
const GH = 120;

const SHOW = ((RESPAWN - GHOST) * 1000) / TICK_HZ;
const BACK = (RESPAWN * 1000) / TICK_HZ;

export interface Thing3D {
  x: number;
  y: number;
  /** Drawn radius, world units. */
  r: number;
  color: string;
  alpha: number;
}

export interface Obstacle3D {
  o: Obstacle;
  /** Where it was when removed. */
  from: Obstacle;
  /** Ms since removed (-1: in play), since it came back, since the puck last hit it. */
  ms: number;
  back: number;
  age: number;
  hits: number;
  angle: number;
}

/** A genie's spell: genie and victim (world units), the share of it left, its fade-out (0 → 1). */
export interface Spell3D {
  gx: number;
  gy: number;
  vx: number;
  vy: number;
  left: number;
  fade: number;
}

export interface View3D {
  arena: Arena;
  size: number;
  now: number;
  puck?: { x: number; y: number; r: number; fast: boolean };
  paddles: Thing3D[];
  obs: Obstacle3D[];
  spells: Spell3D[];
  /** A puck let up by a vortex: where, and how far its splash is (0 → 1). */
  splash?: { x: number; y: number; q: number };
  /** The last toucher's colour: the puck's glow and trail take it. */
  tint?: string;
  /** Rings spreading where the puck hit a mallet or a board: where, how far (0 → 1), colour. */
  rings?: [x: number, y: number, q: number, color: string][];
  /** The boards lit up (a goal): how much (0 → 1), in what colour. */
  lit?: [a: number, color: string];
  /** The own target, where the own mallet lags behind it: a ring there, in its colour. */
  aim?: [x: number, y: number, color: string];
}

/** The end of the match: the three on the podium, first to third, and the colours in the crowd. */
export interface Podium3D {
  now: number;
  top: { id: number; color: string }[];
  crowd: string[];
}

export interface Scene3D {
  draw(v: View3D): void;
  /** Draws the podium; gives where a point of it stands on the canvas (a fraction of it). */
  podium(v: Podium3D): (x: number, y: number, z: number) => [number, number];
  /** Canvas fraction (0..1, from the top left) → world units, on the plane h (base units) above the rink. */
  unproject(fx: number, fy: number, h: number, size: number): [number, number];
  /** World point (h above the rink) → canvas fraction. */
  project(x: number, y: number, h: number, size: number): [number, number];
  /** Seen from behind that team's goal. */
  side(team: number): void;
  /** Canvas size (device px), and the top of the room the table has (a fraction of the height). */
  resize(w: number, h: number, top: number): void;
  destroy(): void;
}

/** The podium's steps, first to third: where (x), how high; and how wide, how deep they are. */
export const STEPS = [
  [0, 560],
  [-640, 400],
  [640, 330],
];
const SW = 640;
const SD = 560;

/** What makes a scene: its light, its table's colours (0..1) and surface, its weather. */
interface Theme {
  /** Which ground and table materials the shader paints. */
  id: number;
  /** The horizon, and the haze far ground fades into; the sky overhead; the sun, and where it is. */
  clear: V3;
  sky: V3;
  sun: V3;
  at: V3;
  board: V3;
  cap: V3;
  /** The boards' material (see FS). */
  mat: number;
  plate: V3;
  post: V3;
  net: V3;
  /** Seen under a see-through surface. */
  deep: V3;
  /** Surface opacity (1: no reflections). */
  alpha: number;
  puck: V3;
  top: V3;
  /** Particles: colour, size, count; how they move is the scene's (see weather). */
  flake: V3;
  flakeSize: number;
  flakes: number;
}

const ICE: Theme = {
  id: 0,
  clear: [0.5, 0.62, 0.78],
  sky: [0.22, 0.38, 0.66],
  sun: [2.6, 1.95, 1.35],
  at: [0.35, 0.62, -0.7],
  board: [0.86, 0.89, 0.93],
  cap: [0.09, 0.25, 0.5],
  mat: 0,
  plate: [0.85, 0.65, 0.1],
  post: [0.75, 0.07, 0.07],
  net: [0.95, 0.97, 1],
  deep: [0.6, 0.74, 0.86],
  alpha: 0.86,
  puck: [0.05, 0.06, 0.08],
  top: [0.12, 0.14, 0.18],
  flake: [1, 1, 1],
  flakeSize: 9000,
  flakes: 90,
};

const THEMES: Record<string, Theme> = {
  ice: ICE,
  // A ship's rail and a rope net round a turquoise lagoon; the puck a gold doubloon.
  sea: {
    ...ICE,
    id: 1,
    clear: [0.55, 0.76, 0.88],
    sky: [0.12, 0.38, 0.72],
    sun: [2.7, 2.45, 2],
    at: [0.45, 0.8, -0.5],
    board: [0.42, 0.25, 0.13],
    cap: [0.58, 0.37, 0.2],
    mat: 8,
    plate: [0.75, 0.6, 0.35],
    post: [0.42, 0.25, 0.13],
    net: [0.85, 0.75, 0.53],
    deep: [0.03, 0.25, 0.35],
    alpha: 0.85,
    puck: [0.7, 0.45, 0.1],
    top: [0.95, 0.7, 0.2],
    flakes: 0,
  },
  // Sandstone boards with a band of zellige; matt sand, blowing; the puck set with a ruby.
  desert: {
    ...ICE,
    id: 2,
    clear: [0.8, 0.64, 0.48],
    sky: [0.3, 0.45, 0.68],
    sun: [3, 2.2, 1.35],
    at: [0.5, 0.55, -0.65],
    board: [0.72, 0.52, 0.33],
    cap: [0.66, 0.46, 0.28],
    mat: 9,
    plate: [0.07, 0.25, 0.55],
    post: [0.72, 0.52, 0.33],
    net: [0.85, 0.66, 0.36],
    deep: [0.8, 0.65, 0.4],
    alpha: 1,
    puck: [0.7, 0.45, 0.1],
    top: [0.7, 0.04, 0.12],
    flake: [1, 0.93, 0.75],
    flakeSize: 4000,
    flakes: 70,
  },
  classic: {
    ...ICE,
    id: 3,
    clear: [0.07, 0.05, 0.13],
    sky: [0.24, 0.2, 0.42],
    sun: [1.2, 1.1, 1.25],
    at: [0.25, 0.9, -0.3],
    board: [0.07, 0.1, 0.16],
    cap: [0.12, 0.16, 0.24],
    plate: [1, 0.7, 0.15],
    post: [0.9, 0.65, 0.15],
    deep: [0.03, 0.08, 0.13],
    puck: [0.88, 0.9, 0.92],
    top: [0.95, 0.95, 0.95],
    flakes: 0,
  },
  // The end of the match: a hall at night, its floodlights on the podium.
  podium: {
    ...ICE,
    id: 4,
    clear: [0.05, 0.07, 0.14],
    sky: [0.3, 0.36, 0.52],
    sun: [2.5, 2.35, 2.1],
    at: [-0.35, 0.75, 0.6],
    deep: [0.03, 0.04, 0.07],
    flakes: 0,
  },
};

// c: colour and material (see FS). A crowd point (10) carries its size in n, its jump, who it is.
const VS = `#version 300 es
in vec3 p,n;in vec4 c;uniform mat4 V,M;uniform vec4 R;uniform float Z;out vec3 wp,wn,lp;out vec4 k;
void main(){vec4 w=M*vec4(p,1.);k=c;float z=min(Z/2500.,1e3);if(c.w>9.5&&c.w<10.5){w.y+=abs(sin(R.w*.004+p.x*7.+p.z))*n.y;z=1e4;}
wp=w.xyz;lp=p;wn=mat3(transpose(inverse(M)))*n;gl_Position=V*w;gl_PointSize=min(Z*(z>9e3?n.x:1.)/gl_Position.w,z);}`;

// Materials: 0 paint or plastic, 1 the rink's surface (texture T), 2 soft disc, 3 soft point, 4 flat
// colour, 5 soft ring, 6 the ground, 7 bark, leaves and rock (snow settles on it on the ice), 8
// wood, 9 sandstone, 10 someone in the crowd (a point), 11 skin and cloth, 12 a screen, 13 metal,
// 14 water, 15 a beam of light.
// The scene (J) picks the ground and the rink's surface. X: noise, a random value a texel. H: what
// the sun reaches (the shadow map, W to it). Colours are lit linear, then tone mapped.
// In it: h, bumps in base units; s, sheen; g, its sharpness; w, water (1 the sea, 2 the rink's); l, how
// much sun gets there. Bumps tilt the normal down their slope as seen on screen, less and less far
// away; the top corners are darker, where the scores and names are read.
const FS = `#version 300 es
precision highp float;in vec3 wp,wn,lp;in vec4 k;uniform vec3 E,Q,L,U,Y;uniform vec4 R;uniform float A,F,G,J;uniform mat4 W;uniform sampler2D T,X;uniform highp sampler2DShadow H;out vec4 o;
float n(vec2 p){vec2 i=floor(p),f=p-i;return texture(X,(i+f*f*(3.-2.*f)+.5)/256.).r;}
float f(vec2 p){return n(p)*.5+n(p*2.1+9.)*.26+n(p*4.3+5.)*.15+n(p*8.7)*.09;}
float m3(vec3 p){float i=floor(p.y),f=p.y-i;f=f*f*(3.-2.*f);return mix(n(p.xz+i*17.3),n(p.xz+i*17.3+17.3),f);}
float sea(vec2 z,float t){return J==1.&&abs(z.x)<${(W / 2).toFixed(1)}&&abs(z.y)<${(H / 2).toFixed(1)}?(n(z/60.+t)+n(z/37.-t*1.2))*3.:(n(z/170.+t*.35)+n(z/90.-t*.4)*.6)*34.+(n(z/34.+t)+n(z/21.-t))*4.5;}
vec3 lin(vec3 c){return pow(c,vec3(2.2));}
vec3 sky(vec3 r){return mix(lin(Q),lin(Y),smoothstep(-.05,.6,r.y))*1.3;}
float web(vec2 p,float t){float a=n(p+t)*.8+n(p*2.3-t)*.2-n(p*1.3-t*.8+40.);a=max(1.-abs(a)*2.2,0.);return a*a*a*(.35+.65*a*a*a);}
void main(){
if(F>1.)return;
float K=floor(k.a+.5),d=length(lp.xz),t=R.w*.001;vec3 C=k.rgb;
if(K==2.){o=vec4(C,A*(1.-smoothstep(0.,1.,d)));return;}
if(K==5.){o=vec4(C,A*smoothstep(.6,.85,d)*(1.-smoothstep(.85,1.,d)));return;}
if(K==3.){vec2 q=gl_PointCoord-.5;o=vec4(C,A*max(1.-4.*dot(q,q),0.));return;}
if(K==4.){o=vec4(C,A);return;}
vec3 P=wp,N=normalize(wn);
if(K==10.){vec2 q=gl_PointCoord*vec2(2.,-2.)+vec2(-1.,1.),a=(q-vec2(0.,.36))/vec2(.17,.23),b=(q+vec2(0.,1.))/vec2(.46,1.12);float i=fract(wn.z*7.),r=dot(a,a),z=pow(abs(b.x),2.6)+pow(max(b.y,0.),3.2);
vec3 e=mix(vec3(.2,.11,.07),vec3(.8,.56,.43),i);q.x=abs(q.x);
if(r<1.){N=vec3(a,sqrt(1.-r));C=a.y>.35+.3*a.x*a.x-step(.6,i)*abs(a.x)*.9?vec3(.09,.06,.05)+.25*step(.8,i):e;}
else if(z<1.){N=vec3(b*.8,.6);}
else{float c=wn.z>.55?clamp((q.y+.15)/.8,0.,1.):0.;a=(q-mix(vec2(.4,-.15),vec2(.5,.65),c))/.085;r=dot(a,a);if(wn.z<.55||r>1.)discard;N=vec3(a,sqrt(1.-r));if(c>.45)C=e;}
C=mix(vec3(dot(C,vec3(.3,.6,.1))),C,.8)*.42;}
if(F>0.){P.y=-P.y;N.y=-N.y;}
vec3 v=normalize(E-P);if(dot(N,v)<0.)N=-N;
vec2 q=P.xz+P.y*vec2(.6,.35);
float h=0.,s=.04,g=60.,w=0.,e=length(wp-E),y=P.y+900.;
C=lin(C);
if(K==14.)w=1.;
if(K==1.){
vec2 u=P.xz/vec2(${W}.,${H}.)+.5;
if(J==1.){u+=(vec2(n(P.xz/60.+t),n(P.xz/60.-t))-.5)*.008;}
C=lin(texture(T,u).rgb);
if(J==0.){float a=f(P.xz/70.);C*=.8+.25*a;C+=.05*web(P.xz/90.,0.);h=f(P.xz*vec2(.02,.2))*.5;s=.06;g=300.;}
if(J==1.){float a=web(P.xz/75.,t*.5);C=C*.8+vec3(.05,.16,.15)*(a+web(P.xz/48.+7.,t*.4)*.6);w=2.;s=.03;g=120.;}
if(J==2.){float a=f(P.xz/60.);h=sin(P.x*.11+a*22.+P.z*.03)*.8+n(P.xz/2.)*.8;C*=.75+.35*a+.15*n(P.xz/1.5);s=.01;g=8.;}
if(J==3.){s=.04;g=900.;}
}
if(K==6.){
s=.01;g=10.;float a=f(q/260.),b=f(q/30.);
if(J==0.){C=mix(vec3(.4,.48,.6),vec3(.56,.6,.68),a);h=b*26.+n(q/7.)*1.5;s=.03;g=30.;C+=smoothstep(.96,1.,n(q/3.))*.5*step(e,4e3);}
if(J==1.){float z=k.r*900.-450.;C=mix(vec3(.62,.48,.29),vec3(.09,.17,.04),smoothstep(70.,130.,z+a*60.-20.))*(.7+.6*b);h=b*20.;if(z<0.)w=1.;}
if(J==2.){h=sin(q.x*.045+q.y*.014+a*30.)*3.5*smoothstep(7e3,2e3,e)+b*14.;C=mix(vec3(.5,.29,.13),vec3(.68,.44,.22),a)*(.85+.3*n(q/3.));}
if(J==3.){vec2 z=abs(fract(q/420.)-.5);float l=smoothstep(.49,.482,max(z.x,z.y));C=vec3(.018,.014,.03)*(l*.8+.2)*(.6+.8*b);s=.09;g=60.;
C+=l*.09*(vec3(1.,.08,.4)*pow(n(q/900.),3.)+vec3(.05,.5,1.)*pow(n(q/900.+31.),3.));}
if(J==4.){C=vec3(.012,.018,.035);s=.12;g=90.;}
}
if(K==7.){float a=m3(P/26.)*.6+m3(P/9.)*.4;C*=.45+1.1*a;h=a*(J==0.?3.:16.);s=.02;g=12.;
if(J==0.){a=smoothstep(.55,.87,N.y+a*1.1-.55);C=mix(C,vec3(.55,.6,.68),a);h*=1.-a*.6;}}
if(K==8.){vec2 u=abs(P.x)>${(W / 2).toFixed(1)}&&abs(P.z)<${(H / 2 + 40).toFixed(1)}?P.zx:P.xz;u.y+=P.y;float x=smoothstep(1.2,.3,fwidth(u.y)*.4),a=mix(.5,n(vec2(u.x*.004,u.y*.16+n(u*.006)*3.)),x)*.65+mix(.5,n(vec2(u.x*.02,u.y*.4)),x)*.35;
float j=abs(fract(u.x/520.)-.5);j=smoothstep(.4985,.4965,j);C*=(.55+.8*a)*(.3+.7*j)*(.8+.4*n(vec2(floor(u.x/520.+.0)*7.+3.5,2.5)));h=a*2.*j*x;s=.03;g=36.;}
if(K==9.){vec2 u=abs(N.y)>.6?(abs(P.x)>${(W / 2).toFixed(1)}&&abs(P.z)<${(H / 2 + 40).toFixed(1)}?P.zx:P.xz):vec2(P.x+P.z,P.y);if(abs(P.x)<${(W / 2 + 80).toFixed(1)}&&abs(P.z)<${(H / 2 + 80).toFixed(1)})u.y=30.;float i=floor(u.y/60.);u.x+=i*70.;
vec2 z=abs(fract(u/vec2(170.,60.))-.5)*vec2(170.,60.);float j=smoothstep(0.,4.,min(85.-z.x,30.-z.y)),a=f(q/14.);C*=(.6+.7*a)*(.55+.45*j)*(.85+.3*n(floor(u/vec2(170.,60.))*3.+.5));h=a*7.+j*3.;s=.015;g=10.;}
if(K==11.||K==10.){s=.02;g=14.;}
if(K==15.){o=vec4(C,A*(1.-lp.y)*pow(abs(dot(N,v)),3.));return;}
if(K==13.){s=.55;g=70.;}
if(K==12.){vec2 z=vec2(P.x+P.z,P.y);if(J==4.){float a=fract(z.x/1500.+abs(y-1020.)/500.-t*.25);z=fract(z/14.)-.5;o=vec4(k.rgb*(.12+1.3*pow(a,3.)+.6*step(.93,a))*smoothstep(.5,.2,length(z)),1.);return;}
z=floor(z/11.+vec2(floor(t*1.5),0.));vec2 b=floor(z/9.),i=z-b*9.;i.x=abs(i.x-4.);float a=step(max(i.x,abs(i.y-4.)),3.5)*step(.5,n(i+b*13.+7.));o=vec4(mix(k.rgb*(.12+.1*fract(P.y/11.)),mix(k.rgb,vec3(1.),n(b*5.)*.6),a),1.);return;}
if(w==1.){vec2 z=P.xz;float r=k.r*900.-450.;if(K==14.)r=-70.;float a=smoothstep(-260.,0.,r);
C=mix(vec3(.004,.05,.1),vec3(.03,.3,.32),a*a);C+=a*.12*web(z/110.,t*.4);
s=.02;g=250.;
if(K==6.){float b=smoothstep(-46.,-4.,r+18.*sin(t*.8+n(z/300.)*9.))*step(.42,n(z/24.+t*.2)+smoothstep(-30.,0.,r)*.35);C=mix(C,vec3(.75),b);b=smoothstep(.77,.9,n(z/170.+t*.35)*.6+n(z/60.-t*.1)*.45);C=mix(C,vec3(.6),b*.8*smoothstep(.35,.8,n(z/14.)*.5+n(z/31.+t*.3)*.5));}}
vec3 a=dFdx(wp),b=dFdy(wp);if(F>0.){a.y=-a.y;b.y=-b.y;}
vec3 c=cross(b,N),r=cross(N,a);float z=dot(a,c);h*=1./(1.+e*2e-4);
if(h!=0.)N=normalize(abs(z)*N-sign(z)*(dFdx(h)*c+dFdy(h)*r));
if(w>0.){float i=1.5+e*.0015,a=sea(P.xz,t);N=normalize(vec3(a-sea(P.xz+vec2(i,0.),t),i*(1.+e*1e-4),a-sea(P.xz+vec2(0.,i),t)));}
vec4 m=W*vec4(P+normalize(wn)*13.,1.);m.xyz=m.xyz*.5+.5;float l=0.;
for(int i=0;i<9;i++)l+=texture(H,m.xyz+vec3(float(i%3)-1.,float(i/3)-1.,-1.)*vec3(7e-4,7e-4,1e-3))/9.;
if(max(abs(m.x-.5),abs(m.y-.5))>.49)l=1.;
z=dot(N,L);if(K==11.||K==7.)z=(z+.25)/1.25;z=max(z,0.)*l;
if(J==3.&&K==1.)l=0.;
c=C*(mix(lin(Q)*.45,lin(Y)*1.5+.12,N.y*.5+.5)+U*z);
r=reflect(-v,N);
float i=s+(1.-s)*pow(1.-max(dot(N,v),0.),5.)*(g>40.?.9:.12);
c=mix(c,sky(r),i);
c+=U*l*pow(max(dot(r,L),0.),g*.5)*i*g*(w>1.?.03:.09);
c+=G*(C*2.+.12);
c=mix(lin(Q)*(J>2.?1.:1.15),c,exp(-pow(e/(J==1.?11e3:13e3),2.)));
c=c*(2.51*c+.03)/(c*(2.43*c+.59)+.14);
vec2 V=gl_FragCoord.xy/R.xy;c*=1.-.62*smoothstep(.45,.95,V.y)*smoothstep(.16,.42,abs(V.x-.5))-.3*smoothstep(.9,.98,V.y);
o=vec4(pow(clamp(c,0.,1.),vec3(1./2.2)),A);}`;

/** Translate · yaw (about Y) · roll (about the local X) · scale. */
const trs = (x: number, y: number, z: number, sx: number, sy = sx, sz = sx, yaw = 0, roll = 0) => {
  const [c, s, cb, sb] = [Math.cos(yaw), Math.sin(yaw), Math.cos(roll), Math.sin(roll)];
  // prettier-ignore
  return new Float32Array([
    c * sx, 0, -s * sx, 0,
    s * sb * sy, cb * sy, c * sb * sy, 0,
    s * cb * sz, -sb * sz, c * cb * sz, 0,
    x, y, z, 1,
  ]);
};

/** A unit cylinder (y 0 → 1, radius 1) stretched from a to b, w wide. */
const beam = (a: V3, b: V3, w: number): M4 => {
  const d = sub(b, a);
  const u = norm(d);
  const p = norm(cross(u, Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const q = cross(p, u);
  return new Float32Array([...p.map(v => v * w), 0, ...d, 0, ...q.map(v => v * w), 0, ...a, 1]);
};

/** The same matrix reflected in the rink (y → -y). */
const mirror = (m: M4): M4 => {
  const o = m.slice();
  for (const i of [1, 5, 9, 13]) {
    o[i] = -o[i];
  }
  return o;
};

// --- Meshes: interleaved position and normal, triangles unless said otherwise. ---

/** v: its points, to bake it into a room; full: it carries its own colours and materials. */
type Mesh = { b?: WebGLBuffer; n: number; mode: number; v: number[]; full?: boolean };

/** Adds a triangle, its face normal unless normals are given. */
const tri = (out: number[], a: V3, b: V3, c: V3, na?: V3, nb?: V3, nc?: V3) => {
  const f = norm(cross(sub(b, a), sub(c, a)));
  out.push(...a, ...(na ?? f), ...b, ...(nb ?? f), ...c, ...(nc ?? f));
};

/** Cylinder of radius 1 at the bottom, rt at the top, from y 0 to 1, capped unless open. */
const cylinder = (rt = 1, n = 28, open = false) => {
  const v: number[] = [];
  for (let i = 0; i < n; i++) {
    const [a0, a1] = [i, i + 1].map(k => (k / n) * Math.PI * 2);
    const [c0, s0, c1, s1] = [Math.cos(a0), Math.sin(a0), Math.cos(a1), Math.sin(a1)];
    const n0 = norm([c0, 1 - rt, s0]);
    const n1 = norm([c1, 1 - rt, s1]);
    const b0: V3 = [c0, 0, s0];
    const b1: V3 = [c1, 0, s1];
    const t0: V3 = [c0 * rt, 1, s0 * rt];
    const t1: V3 = [c1 * rt, 1, s1 * rt];
    tri(v, b0, t0, b1, n0, n0, n1);
    tri(v, b1, t0, t1, n1, n0, n1);
    if (!open) {
      tri(v, [0, 1, 0], t1, t0, [0, 1, 0], [0, 1, 0], [0, 1, 0]);
      tri(v, [0, 0, 0], b0, b1, [0, -1, 0], [0, -1, 0], [0, -1, 0]);
    }
  }
  return v;
};

/**
 * A tube through points c, r thick at each, smooth: trunks, limbs, and what a lathe turns round an
 * axis (u). fold: how deep its ribs are.
 */
const tube = (c: V3[], r: number[], n = 12, u?: V3, fold = 0) => {
  const v: number[] = [];
  const e = u ?? norm(sub(c[c.length - 1], c[0]));
  const rings = c.map((o, i) => {
    const [a, b] = [Math.max(0, i - 1), Math.min(c.length - 1, i + 1)];
    const d = sub(c[b], c[a]);
    const t = u ?? norm(d);
    const p = norm(cross(t, Math.abs(e[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const q = cross(p, t);
    const l = d[0] * t[0] + d[1] * t[1] + d[2] * t[2];
    return Array.from({ length: n + 1 }, (_, j): [V3, V3] => {
      const [x, y] = [Math.cos((j / n) * Math.PI * 2), Math.sin((j / n) * Math.PI * 2)];
      const k = r[i] * (j & 1 ? 1 - fold : 1);
      const w = p.map((h, m) => h * x + q[m] * y);
      return [
        o.map((h, m) => h + w[m] * k) as V3,
        norm(w.map((h, m) => h * l - t[m] * (r[b] - r[a])) as V3),
      ];
    });
  });
  for (let i = 1; i < c.length; i++) {
    for (let j = 0; j < n; j++) {
      const [[a, na], [b, nb]] = [rings[i - 1][j], rings[i - 1][j + 1]];
      const [[d, nd], [f, nf]] = [rings[i][j], rings[i][j + 1]];
      tri(v, a, d, b, na, nd, nb);
      tri(v, b, d, f, nb, nd, nf);
    }
  }
  return v;
};

/** Turned on a lathe: radius, height pairs from the bottom up. */
const lathe = (...p: number[]) => {
  const c: V3[] = [];
  const r: number[] = [];
  for (let i = 0; i < p.length; i += 2) {
    r.push(p[i]);
    c.push([0, p[i + 1], 0]);
  }
  return tube(c, r, 32, [0, 1, 0]);
};

/** A noise lattice, shared by the ground's relief and the shader's materials. */
const NOISE = new Uint8Array(65536).map((_, i) => rnd(i * 0.37) * 256);
/** Smooth noise, 0 to 1. */
const noise = (x: number, y: number) => {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [a, b] = [x - i, y - j].map(t => t * t * (3 - 2 * t));
  const at = (k: number, l: number) => NOISE[((k + i) & 255) + ((l + j) & 255) * 256] / 255;
  return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b;
};

/** Unit sphere, smooth. */
const sphere = (n = 20, m = 12) => {
  const v: number[] = [];
  const at = (i: number, j: number): V3 => {
    const a = (i / n) * Math.PI * 2;
    const b = (j / m) * Math.PI;
    return [Math.cos(a) * Math.sin(b), Math.cos(b), Math.sin(a) * Math.sin(b)];
  };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
      tri(v, a, b, c, a, b, c);
      tri(v, b, d, c, b, d, c);
    }
  }
  return v;
};

/** A chunk of ice or a boulder, flat-shaded: a sphere pulled about by seed i, its bottom cut flat. */
const chunk = (i: number) => {
  const v = sphere(14, 9);
  for (let k = 0; k < v.length; k += 6) {
    const [x, y, z] = v.slice(k, k + 3);
    const r = 0.62 + 0.6 * noise(x * 1.6 + i * 9 + 50, z * 1.6 + y * 1.9 + 50);
    v.splice(k, 3, x * r, Math.max(-0.3, y * r), z * r);
  }
  const o: number[] = [];
  for (let k = 0; k < v.length; k += 18) {
    tri(o, ...([0, 6, 12].map(j => v.slice(k + j, k + j + 3)) as [V3, V3, V3]));
  }
  return o;
};

/** Axis-aligned box from (x0, y0, z0) to (x1, y1, z1), its top edges bevelled. */
const box = (
  v: number[],
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  bevel = 0,
) => {
  if (bevel) {
    box(v, x0, y0, z0, x1, y1 - bevel, z1);
    y0 = y1 - bevel;
  }
  const p = (i: number): V3 => {
    const e = i & 2 ? bevel : 0;
    return [i & 1 ? x1 - e : x0 + e, i & 2 ? y1 : y0, i & 4 ? z1 - e : z0 + e];
  };
  for (const [a, b, c, d] of [
    [0, 2, 1, 3],
    [4, 5, 6, 7],
    [0, 1, 4, 5],
    [2, 6, 3, 7],
    [0, 4, 2, 6],
    [1, 3, 5, 7],
  ]) {
    tri(v, p(a), p(b), p(c));
    tri(v, p(c), p(b), p(d));
  }
  return v;
};

/** Quad in the XZ plane, -1 to 1, facing up. */
// prettier-ignore
const QUAD = [
  -1, 0, -1, 0, 1, 0, -1, 0, 1, 0, 1, 0, 1, 0, -1, 0, 1, 0,
  1, 0, -1, 0, 1, 0, -1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0,
];

/** The goal cage's net, lines, left goal (the right one turns it round), from its mouth. */
const net = () => {
  const v: number[] = [];
  const l = (a: V3, b: V3) => v.push(...a, 0, 1, 0, ...b, 0, 1, 0);
  const g = GOAL / 2;
  for (let z = -g; z <= g + 1; z += GOAL / 12) {
    l([-ND, 0, z], [-ND, GH, z]);
    l([-ND, GH, z], [0, GH, z]);
  }
  for (let y = 0; y <= GH + 1; y += GH / 5) {
    l([-ND, y, -g], [-ND, y, g]);
    l([0, y, -g], [-ND, y, -g]);
    l([0, y, g], [-ND, y, g]);
  }
  for (let x = 0; x >= -ND - 1; x -= ND / 4) {
    l([x, 0, -g], [x, GH, -g]);
    l([x, 0, g], [x, GH, g]);
    l([x, GH, -g], [x, GH, g]);
  }
  return v;
};

/** '#rgb', '#rrggbb', 'hsl(…)' or any CSS colour → RGB 0..1, mixed toward white by w. */
const rgbOf = (() => {
  const memo = new Map<string, V3>();
  let ctx: CanvasRenderingContext2D | null = null;
  return (css: string, w = 0): V3 => {
    const key = css + w;
    let v = memo.get(key);
    if (!v) {
      ctx ??= document.createElement('canvas').getContext('2d');
      ctx!.fillStyle = '#000';
      ctx!.fillStyle = css;
      const n = parseInt((ctx!.fillStyle as string).slice(1), 16) || 0;
      v = [n >> 16, (n >> 8) & 255, n & 255].map(c => (c / 255) * (1 - w) + w) as V3;
      memo.set(key, v);
    }
    return v;
  };
})();

const scale = (c: V3, k: number): V3 => [c[0] * k, c[1] * k, c[2] * k];

/**
 * Mounts the 3D view on canvas; paint(arena) paints a scene's rink surface flat (markings, sheen,
 * creases), W × H base units. Null without WebGL2.
 */
export const scene = (
  canvas: HTMLCanvasElement,
  paint: (arena: string) => HTMLCanvasElement,
): Scene3D | null => {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  if (!gl) {
    return null;
  }
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(s));
    }
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(prog, 0, 'p');
  gl.bindAttribLocation(prog, 1, 'n');
  gl.bindAttribLocation(prog, 2, 'c');
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const U = Object.fromEntries(
    'V M Z E R A F G J Q L U Y W T X H'.split(' ').map(k => [k, gl.getUniformLocation(prog, k)]),
  );

  const mesh = (v: number[], mode: number = gl.TRIANGLES, full = false): Mesh => {
    const b = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    return { b, n: v.length / (full ? 10 : 6), mode, v: full ? [] : v, full };
  };
  /** Points only, to bake (see bake). */
  const raw = (v: number[]): Mesh => ({ n: 0, mode: 0, v });
  /** A mesh whose points change every frame. */
  const dynamic = (mode: number): Mesh => ({ b: gl.createBuffer()!, n: 0, mode, v: [] });
  const fill = (m: Mesh, v: Float32Array) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.b!);
    gl.bufferData(gl.ARRAY_BUFFER, v, gl.DYNAMIC_DRAW);
    m.n = v.length / 6;
  };

  // The rink, its boards, the cabinet under it.
  const [w2, h2, g2] = [W / 2, H / 2, GOAL / 2];
  const boards: number[] = [];
  const caps: number[] = [];
  const plates: number[] = [];
  for (const s of [-1, 1]) {
    box(boards, -w2 - BT, LOW, s < 0 ? -h2 - BT : h2, w2 + BT, BH, s < 0 ? -h2 : h2 + BT);
    // prettier-ignore
    box(caps, -w2 - BT - 6, BH, s < 0 ? -h2 - BT - 6 : h2 - 4, w2 + BT + 6, BH + CAP, s < 0 ? -h2 + 4 : h2 + BT + 6, 6);
    box(plates, -w2, 0, s < 0 ? -h2 : h2 - 3, w2, 14, s < 0 ? -h2 + 3 : h2);
    for (const e of [-1, 1]) {
      const [x0, x1] = s < 0 ? [-w2 - BT, -w2] : [w2, w2 + BT];
      const [z0, z1] = e < 0 ? [-h2, -g2] : [g2, h2];
      box(boards, x0, LOW, z0, x1, BH, z1);
      box(caps, x0 - 6, BH, z0, x1 + 6, BH + CAP, z1, 6);
      const [p0, p1] = s < 0 ? [-w2, -w2 + 3] : [w2 - 3, w2];
      box(plates, p0, 0, z0, p1, 14, z1);
    }
  }
  const goals: number[][] = [[], []];
  /** Per side, the slot under the goal: through the boards and the cage (deep), or the boards only. */
  const slots: number[][][] = [
    [[], []],
    [[], []],
  ];
  for (const s of [-1, 1]) {
    const x = s * w2;
    const g = goals[(s + 1) / 2];
    // Round posts and bar, a frame at the back.
    for (const e of [-g2, g2]) {
      g.push(
        ...tube(
          [
            [x, 0, e],
            [x, GH, e],
          ],
          [8, 8],
        ),
        ...tube(
          [
            [x, GH, e],
            [x + s * ND, GH, e],
            [x + s * ND, 0, e],
          ],
          [5, 5, 5],
          8,
        ),
      );
    }
    g.push(
      ...tube(
        [
          [x, GH, -g2 - 8],
          [x, GH, g2 + 8],
        ],
        [8, 8],
      ),
    );
    for (const [k, d] of [ND, BT].entries()) {
      box(slots[(s + 1) / 2][k], Math.min(x, x + s * d), -2, -g2, Math.max(x, x + s * d), 0, g2);
    }
  }
  const M = {
    boards: mesh(boards),
    caps: mesh(caps),
    plates: mesh(plates),
    goals: goals.map(g => mesh(g)),
    slots: slots.map(([deep, short]) => [mesh(deep), mesh(short)]),
    cabinet: mesh(
      box([], -w2 - BT + 10, LOW - 150, -h2 - BT + 10, w2 + BT - 10, LOW, h2 + BT - 10),
    ),
    leg: mesh(box([], -1, 0, -1, 1, 1, 1)),
    brick: mesh(box([], -1, -1, -1, 1, 1, 1, 0.12)),
    quad: mesh(QUAD),
    cyl: mesh(cylinder()),
    pin: mesh(cylinder(0.05, 12)),
    funnel: mesh(cylinder(0.12, 28, true)),
    flare: mesh(cylinder(1.25, 20, true)),
    ball: mesh(sphere()),
    net: mesh(net(), gl.LINES),
    points: dynamic(gl.POINTS),
    limb: mesh(cylinder(0.78, 14)),
    beam: mesh(cylinder(4, 40, true)),
    // prettier-ignore
    cup: mesh(lathe(0, 0, 4, 0, 4, 2, 3, 3, 1, 4.5, 0.9, 7, 1.6, 8, 4, 10, 5.6, 14, 6, 19, 6.4, 20, 5.6, 19.6, 4.6, 14, 0, 11)),
    ear: mesh(
      tube(
        [
          [5.8, 18, 0],
          [8.4, 18.4, 0],
          [9, 15.5, 0],
          [7.4, 12.6, 0],
          [4.8, 11.4, 0],
        ],
        [0.5, 0.6, 0.6, 0.6, 0.5],
        8,
      ),
    ),
    // Turned: a rim round a dish, a waist, a knob; the puck, its edges worn, a groove on top.
    // prettier-ignore
    mallet: mesh(lathe(0.9, 0, 0.98, 0.03, 1, 0.1, 0.98, 0.2, 0.92, 0.26, 0.84, 0.25, 0.76, 0.19, 0.5, 0.17, 0.36, 0.24, 0.29, 0.42, 0.27, 0.62, 0.3, 0.8, 0.38, 0.95, 0.41, 1.1, 0.37, 1.25, 0.25, 1.36, 0.1, 1.4, 0, 1.4)),
    puck: mesh(
      lathe(0.94, 0, 1, 0.07, 1, 0.5, 0.94, 0.58, 0.8, 0.6, 0.77, 0.57, 0.74, 0.6, 0, 0.6),
    ),
  };
  const chunks: Mesh[] = [];
  const rock = (i: number) => (chunks[i] ??= mesh(chunk(i)));

  // Surfaces, painted once per scene; mipmapped and anisotropic: the far half is seen at a
  // grazing angle.
  const an = gl.getExtension('EXT_texture_filter_anisotropic');
  const textures = new Map<string, WebGLTexture>();
  const surface = (arena: string) => {
    let t = textures.get(arena);
    if (!t) {
      t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paint(arena));
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (an) {
        gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      }
      textures.set(arena, t);
    }
    return t;
  };

  // Noise on unit 1, the shadow map on unit 2: what the sun sees, by its depth.
  const texture = (
    unit: number,
    size: number,
    inner: number,
    type: number,
    data: Uint8Array | null,
  ) => {
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    const f = data ? gl.RED : gl.DEPTH_COMPONENT;
    gl.texImage2D(gl.TEXTURE_2D, 0, inner, size, size, 0, f, type, data);
    return t;
  };
  texture(1, 256, gl.R8, gl.UNSIGNED_BYTE, NOISE);
  gl.generateMipmap(gl.TEXTURE_2D);
  const SHADOW = 2048;
  const shade = texture(2, SHADOW, gl.DEPTH_COMPONENT24, gl.UNSIGNED_INT, null);
  for (const [k, v] of [
    [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE],
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ]) {
    gl.texParameteri(gl.TEXTURE_2D, k, v);
  }
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shade, 0);
  gl.drawBuffers([gl.NONE]);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.uniform1i(U.X, 1);
  gl.uniform1i(U.H, 2);
  gl.activeTexture(gl.TEXTURE0);

  gl.enableVertexAttribArray(0);
  gl.enableVertexAttribArray(1);
  gl.enable(gl.DEPTH_TEST);

  let side = 0;
  let last: [number, number, number] = [1, 1, 0];
  let cam: Camera = camera(0, 1, 1, 0);
  const resize = (w: number, h: number, top: number) => {
    last = [w, h, top];
    canvas.width = w;
    canvas.height = h;
    cam = camera(side, w, h, top);
  };

  /** Draws m with model matrix t, colour, alpha, material (see FS), glow. */
  const put = (m: Mesh, t: M4, color: V3, a = 1, k = 0, glow = 0) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, m.b!);
    const l = m.full ? 40 : 24;
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, l, 0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, l, 12);
    if (m.full) {
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, l, 24);
    } else {
      gl.disableVertexAttribArray(2);
      gl.vertexAttrib4f(2, ...color, k);
    }
    gl.uniformMatrix4fv(U.M, false, t);
    gl.uniform1f(U.A, a);
    gl.uniform1f(U.G, glow);
    gl.drawArrays(m.mode, 0, m.n);
  };
  const I = trs(0, 0, 0, 1);

  /** A part to draw: lists of them go into the reflection, then the room. */
  type Part = [m: Mesh, t: M4, color: V3, a?: number, k?: number, glow?: number];
  const draws = (parts: Part[], f = (t: M4) => t, min = 0) => {
    for (const [m, t, c, a = 1, k = 0, g = 0] of parts) {
      if (a > min) {
        put(m, f(t), c, a, k, g);
      }
    }
  };
  /** Parts that never move, as one mesh: one draw call, their colours and materials in its points. */
  const bake = (parts: Part[], v: number[] = []) => {
    for (const [m, t, c, , k = 0] of parts) {
      // Normals go through the cofactors: right whatever the scales.
      const [x, y, z] = [0, 4, 8].map((i): V3 => [t[i], t[i + 1], t[i + 2]]);
      const [a, b, d] = [cross(y, z), cross(z, x), cross(x, y)];
      const q = m.v;
      for (let i = 0; i < q.length; i += 6) {
        for (let j = 0; j < 3; j++) {
          v.push(x[j] * q[i] + y[j] * q[i + 1] + z[j] * q[i + 2] + t[12 + j]);
        }
        v.push(
          ...norm([0, 1, 2].map(j => a[j] * q[i + 3] + b[j] * q[i + 4] + d[j] * q[i + 5]) as V3),
          ...c,
          k,
        );
      }
    }
    return mesh(v, gl.TRIANGLES, true);
  };
  /** Parts placed by B, the same alpha and glow for all. */
  const group =
    (out: Part[], B: M4, a: number, glow: number) =>
    (m: Mesh, t: M4, c: V3, k = 0) =>
      out.push([m, mul(B, t), c, a, k, glow]);

  const mallet = (out: Part[], x: number, z: number, r: number, css: string, a: number) =>
    out.push([M.mallet, trs(x, 0, z, r), scale(rgbOf(css), 0.92), a, 0, 0.03]);

  const BLACK: V3 = [0.1, 0.12, 0.16];
  const WHITE: V3 = [0.95, 0.96, 0.98];
  const ORANGE: V3 = [0.95, 0.55, 0.1];
  const GOLD: V3 = [0.95, 0.76, 0.19];

  /** A penguin sliding on its belly along +x of its yaw, roll its wobble, y off the ice. */
  // prettier-ignore
  const penguin = (out: Part[], x: number, z: number, r: number, yaw: number, roll: number, y = 0, a = 1, glow = 0) => {
    const p = group(out, trs(x, y, z, 1, 1, 1, yaw, roll), a, glow);
    p(M.ball, trs(-0.05 * r, 0.46 * r, 0, r, 0.44 * r, 0.62 * r), BLACK);
    p(M.ball, trs(0.02 * r, 0.36 * r, 0, 0.95 * r, 0.36 * r, 0.56 * r), WHITE);
    p(M.ball, trs(0.9 * r, 0.6 * r, 0, 0.42 * r), BLACK);
    p(M.ball, trs(1.08 * r, 0.56 * r, 0, 0.3 * r, 0.3 * r, 0.32 * r), WHITE);
    p(M.pin, beam([1.25 * r, 0.55 * r, 0], [1.57 * r, 0.55 * r, 0], 0.11 * r), ORANGE);
    for (const s of [-1, 1]) {
      p(M.ball, trs(1.12 * r, 0.76 * r, s * 0.17 * r, 0.08 * r), WHITE);
      p(M.ball, trs(1.17 * r, 0.77 * r, s * 0.18 * r, 0.045 * r), BLACK);
      p(M.ball, trs(0.05 * r, 0.5 * r, s * 0.6 * r, 0.55 * r, 0.08 * r, 0.2 * r, s * 0.35), BLACK);
      p(M.ball, trs(-r, 0.18 * r, s * 0.2 * r, 0.22 * r, 0.08 * r, 0.12 * r, s * 0.3), ORANGE);
    }
  };

  /** A shark swimming along +x of its yaw, half out of the water, its tail beating. */
  const shark = (
    out: Part[],
    x: number,
    z: number,
    r: number,
    yaw: number,
    now: number,
    a = 1,
    glow = 0,
  ) => {
    const beat = Math.sin(now / 120 + x * 0.01) * 0.25;
    const p = group(out, trs(x, 0, z, 1, 1, 1, yaw + beat * 0.3, 0), a, glow);
    const grey: V3 = [0.5, 0.56, 0.6];
    const fin: V3 = [0.36, 0.42, 0.47];
    p(M.ball, trs(0, -0.12 * r, 0, 1.3 * r, 0.45 * r, 0.5 * r), grey);
    p(M.ball, trs(0.1 * r, -0.25 * r, 0, 1.1 * r, 0.32 * r, 0.42 * r), [0.89, 0.92, 0.94]);
    // Dorsal fin, side fins, the tail across the back.
    p(M.pin, trs(-0.1 * r, 0.2 * r, 0, 0.45 * r, 0.75 * r, 0.07 * r), fin);
    for (const s of [-1, 1]) {
      p(M.ball, trs(0.25 * r, -0.12 * r, s * 0.5 * r, 0.35 * r, 0.05 * r, 0.25 * r, s * -0.5), fin);
      p(M.ball, trs(0.95 * r, 0.06 * r, s * 0.24 * r, 0.07 * r), BLACK);
    }
    p(M.ball, trs(-1.35 * r, 0.05 * r, 0, 0.3 * r, 0.45 * r, 0.05 * r, beat), fin);
  };

  /** A genie floating, its wisp of a tail down to the sand, facing the way it drifts. */
  const genie = (
    out: Part[],
    x: number,
    z: number,
    r: number,
    yaw: number,
    now: number,
    i: number,
    a = 1,
    glow = 0,
  ) => {
    const y0 = r * (0.35 + 0.08 * Math.sin(now / 400 + i));
    const p = group(out, trs(x, y0, z, 1, 1, 1, yaw, 0), a, glow + 0.12);
    const blue: V3 = [0.25, 0.56, 0.9];
    p(M.pin, trs(0, 0.9 * r, 0, 0.48 * r, -0.95 * r, 0.48 * r), scale(blue, 0.85));
    p(M.ball, trs(0, 1.15 * r, 0, 0.52 * r, 0.42 * r, 0.42 * r), blue);
    p(M.ball, trs(0.04 * r, 1.65 * r, 0, 0.3 * r), [0.36, 0.66, 0.96]);
    p(M.ball, trs(0, 1.88 * r, 0, 0.34 * r, 0.2 * r, 0.34 * r), GOLD);
    p(M.ball, trs(0.3 * r, 1.9 * r, 0, 0.07 * r), [0.83, 0.1, 0.2]);
    // Arms folded across the chest, gold bands at the wrists.
    p(M.ball, trs(0.28 * r, 1.22 * r, 0, 0.14 * r, 0.12 * r, 0.5 * r), scale(blue, 0.8));
    for (const s of [-1, 1]) {
      p(M.ball, trs(0.3 * r, 1.22 * r, s * 0.38 * r, 0.12 * r), GOLD);
    }
  };

  const berg = (
    out: Part[],
    i: number,
    x: number,
    z: number,
    r: number,
    hits: number,
    a: number,
    glow: number,
    s = 1,
  ) => {
    const k = s * (1 - hits * 0.07);
    out.push([
      rock(i),
      trs(x, 0, z, r * k, r * 0.95 * k, r * k, i * 1.7),
      [0.86 - hits * 0.12, 0.95 - hits * 0.06, 1],
      a,
      0,
      glow + 0.06,
    ]);
  };

  /**
   * A vortex: a funnel down into the water (drawn under it, deep), foam turning round its rim and
   * spiralling in, the way it spins the puck (d).
   */
  const vortex = (
    deep: Part[],
    over: Part[],
    x: number,
    z: number,
    r: number,
    d: number,
    now: number,
    a: number,
    glow: number,
    s = 1,
  ) => {
    deep.push([M.funnel, trs(x, 0, z, r * s, -r * 1.6 * s, r * s), [0.02, 0.18, 0.26], a, 0, glow]);
    over.push([M.quad, trs(x, 1, z, r * s), [0.01, 0.12, 0.2], 0.55 * a, 2]);
    for (let j = 0; j < 14; j++) {
      const k = j / 14;
      const t = -d * now * 0.004 + k * Math.PI * 2;
      const rr = r * s * (0.95 - 0.55 * ((k * 3) % 1));
      over.push([
        M.ball,
        trs(
          x + Math.cos(t) * rr,
          2,
          z + Math.sin(t) * rr,
          r * s * (0.1 - 0.04 * ((k * 3) % 1)),
          4,
          r * 0.07 * s,
        ),
        WHITE,
        0.85 * a,
        0,
        0.2,
      ]);
    }
  };

  /** A whirlwind of sand: bands widening as they rise, each turning and swaying, dust round it. */
  const whirlwind = (
    over: Part[],
    x: number,
    z: number,
    r: number,
    d: number,
    now: number,
    i: number,
    a: number,
    glow: number,
    s = 1,
  ) => {
    const sand: V3 = [0.86, 0.68, 0.42];
    for (let j = 0; j < 7; j++) {
      const sway = Math.sin(now / 300 + j * 0.8 + i) * r * 0.08 * j;
      const rr = r * s * (0.32 + 0.085 * j);
      over.push([
        M.flare,
        trs(x + sway, j * r * 0.4 * s, z, rr, r * 0.38 * s, rr, -d * now * 0.006 * (1 + j * 0.2)),
        scale(sand, 1 - j * 0.04),
        0.4 * a,
        0,
        glow,
      ]);
    }
    for (let j = 0; j < 12; j++) {
      const t = -d * now * 0.005 + j * 0.52;
      const h = ((now / 900 + j / 12) % 1) * r * 2.8 * s;
      const rr = r * s * (0.45 + (0.6 * h) / (r * 2.8 * s));
      over.push([
        M.ball,
        trs(x + Math.cos(t) * rr, h, z + Math.sin(t) * rr, r * 0.06),
        sand,
        0.8 * a,
        0,
        glow,
      ]);
    }
  };

  // The room round the table, its scene's: the ground's relief, and what stands on it, all round, out
  // of the table's way. Baked once per scene into one mesh, from the same shapes.
  const FLOOR = -900;
  const WOOD: V3 = [0.3, 0.2, 0.13];
  /** Where the ground rises (isles) or sinks (the oasis): x, z, radius, height. */
  let bumps: [number, number, number, number][] = [];
  /** The ground above FLOOR, in a scene: drifts and far peaks, isles in the sea, dunes. */
  const relief = (id: number, x: number, z: number) => {
    // 0 round the table, 1 past its surroundings.
    const r = Math.hypot(x / 1.35, z / 0.85);
    const e = Math.min(1, Math.max(0, (r - 1300) / 2200));
    const far = Math.max(0, r - 5500) / 6500;
    const a = noise(x / 900 + 50, z / 900) * 0.7 + noise(x / 300, z / 300 + 9) * 0.3;
    let h = 0;
    if (id == 0) {
      const p = 1 - Math.abs(2 * noise(x / 2600, z / 2600 + 20) - 1);
      h = a * 330 * e + far * p * 5500 + far * a * 1500;
    } else if (id == 1) {
      h = -450;
    } else if (id == 2) {
      // Crests across the wind, bent by the noise.
      const p = 1 - Math.abs(2 * noise(x / 1500 + a, z / 3600 + a * 0.6) - 1);
      h = (p ** 2 * 750 + a * 160) * e * (1 + far);
    }
    for (const [bx, bz, br, bh] of bumps) {
      const k = 1 - ((x - bx) ** 2 + (z - bz) ** 2) / (br * br * (0.7 + 0.6 * a));
      h += k > 0 ? bh * k * (0.7 + 0.6 * a) : 0;
    }
    return h;
  };
  const ground = (id: number) => {
    const v: number[] = [];
    const n = 150;
    const at = (i: number, j: number): V3 => {
      const [x, z] = [i, j].map(k => {
        const u = (2 * k) / n - 1;
        return Math.sign(u) * (Math.abs(u) * 3600 + Math.abs(u) ** 3 * 11000);
      });
      return [x, relief(id, x, z), z];
    };
    // Under water the mesh stays flat: the depth goes with it, in the colour.
    const w = id == 1 ? 0 : -1e4;
    const put = (p: V3) => {
      const [x, h, z] = p;
      const d = (a: number, b: number) =>
        Math.max(w, relief(id, x - a, z - b)) - Math.max(w, relief(id, x + a, z + b));
      v.push(x, FLOOR + Math.max(w, h), z, ...norm([d(40, 0), 80, d(0, 40)]));
      v.push(h / 900 + 0.5, 0, 0, 6);
    };
    const g = Array.from({ length: n + 1 }, (_, i) =>
      Array.from({ length: n + 1 }, (_, j) => at(i, j)),
    );
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        for (const [a, b] of [
          [0, 0],
          [0, 1],
          [1, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ]) {
          put(g[i + a][j + b]);
        }
      }
    }
    return v;
  };

  /** A fir, 1 high: branches in whorls, each a small roof drooping from the trunk. */
  const fir = () => {
    const v: number[] = [];
    for (let j = 0; j < 21; j++) {
      const q = j / 21;
      for (let k = 0; k < 13; k++) {
        const i = j * 13 + k;
        const a = (k / 13) * 6.283 + j * 1.9 + rnd(i) * 0.5;
        const l = 0.02 + 0.33 * (1 - q) ** 0.85 * (0.7 + 0.45 * rnd(i + 200));
        const y = 0.13 + 0.85 * q;
        const [c, d] = [Math.cos(a), Math.sin(a)];
        const at = (r: number, w: number, h: number): V3 => [
          c * l * r - d * l * w,
          y + l * h,
          d * l * r + c * l * w,
        ];
        const [b, t, m] = [at(0, 0, 0.25), at(1, 0, -0.42), at(0.6, 0, -0.03)];
        const [e, f] = [at(0.5, 0.33, -0.3), at(0.5, -0.33, -0.3)];
        tri(v, b, m, e);
        tri(v, e, m, t);
        tri(v, b, f, m);
        tri(v, f, t, m);
      }
    }
    return raw(v);
  };
  /** A palm's crown, 1 long: fronds arching out, their leaflets hanging both sides of the rib. */
  const crown = () => {
    const v: number[] = [];
    for (let k = 0; k < 13; k++) {
      const a = k * 2.4 + rnd(k) * 0.4;
      const [c, d, up] = [Math.cos(a), Math.sin(a), 0.25 + 0.75 * rnd(k + 20)];
      const at = (r: number, w: number, h: number): V3 => [
        c * r - d * w,
        up * r * 1.1 - 1.35 * r * r + h,
        d * r + c * w,
      ];
      for (let j = 0; j < 13; j++) {
        const [r0, r1] = [j / 13, (j + 1.25) / 13];
        const w = 0.26 * Math.sin(0.35 + r0 * 2.7);
        for (const e of [w, -w]) {
          tri(v, at(r0, 0, 0), at(r1, 0, 0), at(r1 + 0.1, e, -Math.abs(e) * 0.55));
        }
      }
    }
    return raw(v);
  };
  /** A hull, 1 half-long: a tube pinched at its ends, cut flat at the deck. */
  const hull = () => {
    const x = [-1, -0.96, -0.6, 0, 0.45, 0.8, 1.05];
    const v = tube(
      x.map(k => [k, 0.05 * k * k, 0]),
      [0, 0.2, 0.3, 0.33, 0.28, 0.14, 0],
      20,
    );
    for (let i = 0; i < v.length; i += 6) {
      if (v[i + 1] > 0.06) {
        v.splice(i + 1, 5, 0.06 + 0.06 * v[i] ** 2, v[i + 2], 0, 1, 0);
      }
    }
    return raw(v);
  };
  /** A sail filled by the wind: foot 1 long, 1 high, its belly in z. */
  const sail = () => {
    const v: number[] = [];
    const at = (i: number, j: number): V3 => {
      const [y, x] = [j / 8, (i / 8) * (1 - j / 8) ** 0.8];
      return [x, y, 0.55 * Math.sin((i / 8) * 3) * Math.sin(0.3 + y * 2.8) * (1 - y)];
    };
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 8; j++) {
        tri(v, at(i, j), at(i + 1, j), at(i, j + 1));
        tri(v, at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
      }
    }
    return raw(v);
  };
  /** A flat outline (x, y pairs), z -1 to 1. */
  const prism = (...o: number[]) => {
    const v: number[] = [];
    const p = (i: number, z: number): V3 => [o[(i * 2) % o.length], o[(i * 2 + 1) % o.length], z];
    for (let i = 0; i < o.length / 2; i++) {
      tri(v, p(i, -1), p(i, 1), p(i + 1, -1));
      tri(v, p(i + 1, -1), p(i, 1), p(i + 1, 1));
      for (const z of [-1, 1]) {
        tri(v, p(0, z), p(i, z), p(i + 1, z));
      }
    }
    return raw(v);
  };
  /** Shapes only rooms use, made when first needed. */
  const shapes = new Map<() => Mesh, Mesh>();
  const shape = (f: () => Mesh) => shapes.get(f) ?? (shapes.set(f, f()), shapes.get(f)!);

  type Prop = (
    out: Part[],
    x: number,
    y: number,
    z: number,
    s: number,
    i: number,
    yaw: number,
  ) => void;
  const palm: Prop = (out, x, y, z, s, i) => {
    const [a, l] = [i * 2.4, 160 + 200 * rnd(i + 5)];
    const c = [0, 1, 2, 3, 4, 5, 6].map((k): V3 => {
      const q = (k / 6) ** 1.7 * l * s;
      return [x + Math.cos(a) * q, y - 30 + k * 155 * s, z + Math.sin(a) * q];
    });
    out.push([
      raw(
        tube(
          c,
          [48, 34, 29, 26, 24, 23, 26].map(r => r * s),
          9,
        ),
      ),
      I,
      WOOD,
      1,
      7,
    ]);
    const t = c[6];
    out.push(
      [shape(crown), trs(...t, 520 * s, 480 * s, 520 * s, i), [0.16, 0.3, 0.07], 1, 7],
      [
        shape(crown),
        trs(t[0], t[1] - 10, t[2], 430 * s, 300 * s, 430 * s, i + 1),
        [0.24, 0.3, 0.08],
        1,
        7,
      ],
    );
    for (let j = 0; j < 4; j++) {
      out.push([
        M.ball,
        trs(
          t[0] + Math.cos(j * 1.7) * 34 * s,
          t[1] - 30 * s,
          t[2] + Math.sin(j * 1.7) * 34 * s,
          24 * s,
        ),
        [0.3, 0.2, 0.08],
        1,
        7,
      ]);
    }
  };
  const pine: Prop = (out, x, y, z, s, i) => {
    const h = (1100 + 700 * rnd(i)) * s;
    out.push(
      [M.cyl, trs(x, y - 40, z, 26 * s, h * 0.5, 26 * s), WOOD, 1, 7],
      [shape(fir), trs(x, y - 20, z, h, h, h, i), [0.16, 0.25 + 0.06 * rnd(i + 3), 0.21], 1, 7],
    );
  };
  const stone =
    (c: V3): Prop =>
    (out, x, y, z, s, i) => {
      for (let j = 0; j < 3; j++) {
        const r = (190 - 55 * j) * s * (0.7 + 0.6 * rnd(i + j));
        out.push([
          rock((i + j) % 7),
          trs(
            x + Math.cos(i * 2 + j * 2.5) * j * 150 * s,
            y - r * 0.25,
            z + Math.sin(i * 2 + j * 2.5) * j * 150 * s,
            r,
            r * 0.9,
            r * 1.2,
            i + j,
          ),
          c,
          1,
          7,
        ]);
      }
    };
  /** Courses of snow blocks up a dome, a tunnel to its door, facing the table. */
  const igloo: Prop = (out, x, y, z, s, _, yaw) => {
    const B = trs(x, y - 20, z, s, s, s, yaw + Math.PI / 2);
    const c: V3 = [0.75, 0.83, 0.92];
    out.push([M.ball, mul(B, trs(0, 0, 0, 285)), [0.4, 0.52, 0.66], 1, 7]);
    for (let j = 0; j < 8; j++) {
      const e = ((j + 0.5) / 8) * 1.5;
      const n = Math.max(3, Math.round(19 * Math.cos(e)));
      for (let k = 0; k < n; k++) {
        const a = ((k + (j % 2) / 2) / n) * 6.283;
        const r = 288 * Math.cos(e);
        out.push([
          M.brick,
          mul(
            B,
            trs(Math.sin(a) * r, 288 * Math.sin(e), Math.cos(a) * r, (3.03 * r) / n, 26, 20, a, -e),
          ),
          c,
          1,
          7,
        ]);
      }
    }
    for (let k = 0; k < 7; k++) {
      const a = (k / 6 - 0.5) * 3;
      for (const d of [320, 385]) {
        out.push([
          M.brick,
          mul(B, trs(Math.sin(a) * 105, Math.cos(a) * 125 + 10, d, 28, 14, 31, 0, 0)),
          c,
          1,
          7,
        ]);
      }
    }
    out.push([M.ball, mul(B, trs(0, 0, 300, 92, 118, 60)), [0.02, 0.03, 0.06]]);
  };
  const isle: Prop = (out, x, y, z, s, i) => {
    for (let j = 0; j < 3; j++) {
      const [px, pz] = [x + Math.cos(i + j * 2.2) * 210 * s, z + Math.sin(i + j * 2.2) * 210 * s];
      palm(out, px, FLOOR + relief(1, px, pz), pz, s * (0.65 + 0.3 * rnd(i + j)), i + j, 0);
    }
    stone([0.36, 0.34, 0.31])(out, x + 420 * s, FLOOR + 10, z + 200 * s, s * 0.7, i, 0);
    void y;
  };
  const boat: Prop = (out, x, _, z, s, i, yaw) => {
    const B = trs(x, FLOOR, z, s, s, s, yaw + 1.2 + rnd(i));
    const w: V3 = [0.87, 0.84, 0.77];
    const p = (m: Mesh, t: M4, c: V3, k = 0) => out.push([m, mul(B, t), c, 1, k]);
    p(shape(hull), trs(0, 40, 0, 400, 400, 400), i % 2 ? [0.7, 0.72, 0.74] : [0.1, 0.2, 0.36]);
    p(shape(hull), trs(0, 48, 0, 392, 400, 380), [0.52, 0.33, 0.17], 8);
    p(M.brick, trs(-40, 85, 0, 130, 32, 62), w);
    p(M.cyl, trs(70, 50, 0, 9, 980, 9), WOOD);
    p(M.cyl, beam([70, 190, 0], [-330, 170, 0], 8), WOOD);
    p(shape(sail), trs(60, 200, 0, -380, 800, 260), w, 11);
    p(shape(sail), trs(85, 130, 0, 310, 800, 200), w, 11);
  };
  const buoy: Prop = (out, x, _, z, s) => {
    const B = trs(x, FLOOR - 30, z, s, s, s, 0, 0.12);
    const [r, w]: V3[] = [
      [0.7, 0.05, 0.03],
      [0.85, 0.85, 0.82],
    ];
    out.push(
      [raw(lathe(70, 0, 95, 15, 95, 70, 70, 95, 45, 110)), B, r],
      [raw(lathe(45, 110, 38, 180)), B, w],
      [raw(lathe(38, 180, 30, 260, 8, 270, 8, 300)), B, r],
      [M.ball, mul(B, trs(0, 310, 0, 20)), [1, 0.85, 0.4], 1, 4],
    );
  };
  /** Courses of stone, each set back on the one below. */
  const pyramid: Prop = (out, x, y, z, s, i) => {
    const v: number[] = [];
    for (let j = -8; j < 22; j++) {
      const r = 1500 - j * 67;
      box(v, -r, j * 62, -r, r, j * 62 + 62, r, 5);
    }
    out.push([raw(v), trs(x, y + 150, z, s, s, s, 0.6 + i * 0.2), [0.86, 0.66, 0.42], 1, 9]);
  };
  const cactus: Prop = (out, x, y, z, s, i, yaw) => {
    const B = trs(x, y - 20, z, s, s, s, yaw + i);
    // Ribs down each arm, round at the top.
    const arm = (r: number, c: V3[]) =>
      out.push([
        raw(
          tube(
            c,
            c.map((_, k) => r * [1, 1, 1, 1, 0.8, 0.45, 0][k + 7 - c.length]),
            22,
            undefined,
            0.2,
          ),
        ),
        B,
        [0.24, 0.42, 0.19],
        1,
        7,
      ]);
    const h = 480 + 240 * rnd(i);
    arm(62, [
      [0, 0, 0],
      [0, h * 0.5, 0],
      [4, h, 0],
      [4, h + 30, 0],
      [4, h + 52, 0],
      [4, h + 62, 0],
    ]);
    for (const [e, y0, l] of [
      [1, 0.35, 0.45],
      [-1, 0.5, 0.3],
    ]) {
      const [a, b] = [e * 125, h * y0];
      arm(40, [
        [0, b, 0],
        [a * 0.7, b + 8, 0],
        [a, b + 50, 0],
        [a, b + h * l, 0],
        [a, b + h * l + 22, 0],
        [a, b + h * l + 36, 0],
        [a, b + h * l + 42, 0],
      ]);
    }
  };
  /** A pool in a hollow, palms round it. */
  const oasis: Prop = (out, x, y, z, s, i) => {
    out.push([M.cyl, trs(x, y + 60 * s, z, 640 * s, 4, 640 * s), WOOD, 1, 14]);
    for (let j = 0; j < 6; j++) {
      const a = j * 1.05 + i;
      const [px, pz] = [x + Math.cos(a) * 640 * s, z + Math.sin(a) * 640 * s];
      palm(out, px, FLOOR + relief(2, px, pz), pz, s * (0.6 + 0.35 * rnd(i + j)), i + j, 0);
    }
  };
  const NEON: V3[] = [
    [1, 0.15, 0.55],
    [0.15, 0.75, 1],
    [1, 0.7, 0.15],
    [0.45, 1, 0.3],
  ];
  const cabinet: Prop = (out, x, y, z, s, i, yaw) => {
    const B = trs(x, y, z, s, s, s, yaw);
    const n = NEON[(i * 3) % 4];
    const p = (m: Mesh, t: M4, c: V3, k = 0) => out.push([m, mul(B, t), c, 1, k]);
    // Its side panels, edged with light, the body between them, the marquee, the screen, the controls.
    const side = raw(
      prism(
        -190,
        0,
        170,
        0,
        170,
        430,
        260,
        470,
        250,
        520,
        130,
        560,
        60,
        930,
        200,
        1010,
        190,
        1190,
        -190,
        1190,
      ).v,
    );
    for (const e of [-1, 1]) {
      p(side, trs(0, 0, e * 190, 1, 1, 12), scale(n, 0.35));
      p(side, trs(-4, 4, e * 190, 1.02, 1.006, 5), n, 4);
    }
    p(side, trs(-14, 0, 0, 0.94, 0.99, 180), [0.05, 0.05, 0.08]);
    p(M.brick, trs(192, 1100, 0, 6, 72, 172), n.map(k => 0.35 + 0.65 * k) as V3, 4);
    p(M.brick, trs(96, 750, 0, 6, 165, 165, 0), n, 12);
    p(M.cyl, beam([190, 500, -80], [200, 570, -80], 8), [0.6, 0.6, 0.6], 13);
    p(M.ball, trs(201, 580, -80, 19), [0.8, 0.05, 0.05]);
    for (let j = 0; j < 4; j++) {
      p(M.cyl, trs(180 + 34 * (j % 2), 505, 20 + 38 * j, 13, 14, 13), NEON[j], 4);
    }
    for (const c of [-80, 80]) {
      p(M.brick, trs(160, 250, c, 14, 70, 45), [0.3, 0.3, 0.33], 13);
      p(M.brick, trs(175, 270, c, 3, 8, 14), [1, 0.4, 0.1], 4);
    }
  };
  /** Per scene: what, how many, how far from the centre (an ellipse round the table), how big. */
  const ROOMS: Record<string, [Prop, number, number, number, number][]> = {
    ice: [
      [pine, 95, 1800, 7500, 0.95],
      [igloo, 8, 1900, 4500, 0.9],
      [stone([0.3, 0.32, 0.36]), 26, 1600, 6000, 0.7],
    ],
    sea: [
      [isle, 20, 2100, 9500, 0.95],
      [boat, 16, 1900, 8000, 0.75],
      [buoy, 18, 1700, 4500, 0.8],
      [stone([0.3, 0.29, 0.28]), 16, 1900, 6000, 0.9],
    ],
    desert: [
      [oasis, 5, 2100, 5000, 0.8],
      [pyramid, 9, 4500, 9000, 1.1],
      [cactus, 34, 1700, 6000, 0.85],
      [stone([0.55, 0.36, 0.22]), 34, 1600, 6000, 0.6],
    ],
    classic: [],
  };

  /** Draws what casts shadows into the map, ext base units round the centre, at its height y. */
  const shadows = (th: Theme, parts: Part[], ext: number, y: number) => {
    const l = norm(th.at);
    const a = norm(cross([0, 0, 1], l));
    const b = cross(l, a);
    // prettier-ignore
    const m = mul(new Float32Array([
      a[0] / ext, b[0] / ext, -l[0] / 2e4, 0,
      a[1] / ext, b[1] / ext, -l[1] / 2e4, 0,
      a[2] / ext, b[2] / ext, -l[2] / 2e4, 0,
      0, 0, 0, 1,
    ]), trs(0, -y, 0, 1));
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, SHADOW, SHADOW);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(U.V, false, m);
    gl.uniformMatrix4fv(U.W, false, m);
    gl.uniform1f(U.F, 2);
    gl.uniform1f(U.Z, 0);
    draws(parts);
    gl.uniform1f(U.F, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, shade);
    gl.activeTexture(gl.TEXTURE0);
  };

  const rooms = new Map<string, Mesh>();
  const room = (arena: string, th: Theme) => {
    let out = rooms.get(arena);
    if (!out) {
      const parts: Part[] = [];
      const spots: [Prop, number, number, number, number][] = [];
      bumps = [];
      let k = 0;
      for (const [prop, n, r0, r1, size] of ROOMS[arena] ?? []) {
        for (let i = 0; i < n; i++, k++) {
          const a = rnd(k * 3 + 7) * 6.28;
          const r = r0 + (r1 - r0) * rnd(k * 3 + 8);
          // Across, the table is narrower: the ring hugs it there. An aisle stays clear behind
          // each goal, under the round line.
          const [x, z] = [Math.cos(a) * r * 1.35, Math.sin(a) * r * 0.85];
          const s = size * (0.7 + 0.5 * rnd(k * 3 + 9));
          const wide = prop == isle || prop == oasis ? 900 * s : 0;
          if (
            Math.abs(z) < h2 + 450 + wide * 0.7 ||
            // Nothing in a pool, no boat aground.
            bumps.some(b => Math.hypot(x - b[0], z - b[1]) < b[2] + wide)
          ) {
            continue;
          }
          spots.push([prop, x, z, s, k]);
          if (wide) {
            bumps.push([x, z, wide, prop == isle ? 640 : -330 * s]);
          }
        }
      }
      if (th.id == 3) {
        // The arcade: aisles of cabinets, turned to the table.
        for (let i = 0; i < 60; i++) {
          const [e, row] = [i % 2 ? 1 : -1, (i >> 1) % 3];
          spots.push([
            cabinet,
            -4200 + Math.floor(i / 6) * 880 + row * 200,
            e * (h2 + 1000 + row * 1300),
            0.9,
            i,
          ]);
        }
      }
      for (const [prop, x, z, s, i] of spots) {
        const yaw = th.id == 3 ? (z > 0 ? 1.57 : -1.57) : Math.atan2(z, -x);
        prop(parts, x, FLOOR + relief(th.id, x, z), z, s, i, yaw);
      }
      rooms.set(arena, (out = bake(parts, ground(th.id))));
    }
    return out;
  };

  /** Recent puck positions, for a trail on fast shots. */
  const trail: number[] = [];
  const pts = new Float32Array(100 * 6);
  /** The scene the shadow map holds. */
  let cast = '';

  /** The scene's weather: snow drifting down on the ice, sand blowing over the desert. */
  const weather = (arena: string, th: Theme, now: number) => {
    const n = th.flakes;
    for (let i = 0; i < n; i++) {
      const sand = arena == 'desert';
      const x = sand
        ? ((rnd(i + 6100) * (W + 400) + now * (0.25 + rnd(i + 6200) * 0.3)) % (W + 400)) - w2 - 200
        : ((rnd(i + 300) * W + Math.sin(now / 1500 + i) * 40 + W) % W) - w2;
      const y = sand
        ? 10 + rnd(i + 6300) * 160 + Math.sin(now / 500 + i) * 20
        : 20 + 900 - ((now * (0.05 + rnd(i + 400) * 0.08) + rnd(i + 350) * 900) % 900);
      pts.set([x, y, rnd(i + 500) * H - h2, 0, 1, 0], i * 6);
    }
    fill(M.points, pts.subarray(0, n * 6));
    gl.uniform1f(U.Z, th.flakeSize * (canvas.height / 1000));
    put(M.points, I, th.flake, 0.85, 3);
    gl.uniform1f(U.Z, 0);
  };

  /** A frame starts: the scene's light, the eyes, nothing drawn yet. */
  const begin = (th: Theme, now: number, eyes = cam) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...th.clear, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(U.V, false, eyes.VP);
    gl.uniform3fv(U.E, eyes.eye);
    gl.uniform4f(U.R, canvas.width, canvas.height, 0, now);
    gl.uniform3fv(U.Q, th.clear);
    gl.uniform3fv(U.Y, th.sky);
    gl.uniform3fv(U.U, th.sun);
    gl.uniform3fv(U.L, norm(th.at));
    gl.uniform1f(U.J, th.id);
    gl.uniform1f(U.F, 0);
    gl.uniform1f(U.Z, 0);
  };

  const draw = (v: View3D) => {
    const { size: z, now, arena } = v;
    const th = THEMES[arena] ?? ICE;
    const X = (x: number) => x / z - w2;
    const Z = (y: number) => y / z - h2;
    const legs: Part[] = [-1, 1].flatMap(sx =>
      [-1, 1].map((sz): Part => [
        M.leg,
        trs(sx * (w2 - 120), FLOOR, sz * (h2 - 60), 45, LOW - 150 - FLOOR, 45),
        scale(th.board, 0.6),
        1,
        th.mat,
      ]),
    );
    // Shadows of what stands still, once per scene.
    if (cast != arena) {
      cast = arena;
      // prettier-ignore
      shadows(th, [[room(arena, th), I, WHITE], [M.boards, I, WHITE], [M.caps, I, WHITE], [M.cabinet, I, WHITE], ...legs], 4600, 0);
    }
    begin(th, now);
    gl.disable(gl.BLEND);
    gl.depthMask(true);

    // What stands on the rink (reflected, then for real); what lies under a see-through surface
    // (deep: the surface goes over it); what is see-through (drawn last, no depth written).
    // A goal lights the boards up in its colour, fading.
    const [la, lc] = v.lit ?? [0, ''];
    const lit = (c: V3): V3 =>
      la > 0 ? (rgbOf(lc).map((k, i) => c[i] + (k - c[i]) * la) as V3) : c;
    const solid: Part[] = [
      [M.boards, I, lit(th.board), 1, th.mat],
      [M.caps, I, lit(th.cap), 1, th.mat, la * 0.5],
      [M.plates, I, th.plate],
      // The opponents' goal only: the own one would stand in the player's face.
      [M.goals[1 - side], I, th.post],
    ];
    const deep: Part[] = [];
    const ghosts: Part[] = [];
    const blobs: [x: number, z: number, r: number, a: number][] = [];

    /** One obstacle, at (x, z) base units, radius r; alpha a, glow, scale s. */
    const obstacle = (
      o: Obstacle,
      n: number,
      x: number,
      zz: number,
      r: number,
      a: number,
      glow: number,
      s: number,
      hits = 0,
      out = solid,
    ) => {
      const yaw = -Math.atan2(o.vy, o.vx);
      const d = swirl(o, z);
      const parts: Part[] = [];
      if (o.kind == 'iceberg') {
        berg(parts, n, x, zz, r, hits, a, glow, s);
      } else if (o.kind == 'penguin') {
        penguin(parts, x, zz, r * s, yaw, Math.sin(now / 90 + n) * 0.12, 0, a, glow);
      } else if (o.kind == 'shark') {
        shark(parts, x, zz, r * s, yaw, now, a, glow);
      } else if (o.kind == 'genie') {
        genie(parts, x, zz, r * s, yaw, now, n, a, glow);
      } else if (o.kind == 'vortex') {
        vortex(deep, ghosts, x, zz, r, d, now, a, glow, s);
      } else {
        whirlwind(ghosts, x, zz, r, d, now, n, a, glow, s);
      }
      // Sharks swim under the surface: the water goes over what lies below it.
      (o.kind == 'shark' ? deep : a < 1 ? ghosts : out).push(...parts);
    };

    v.obs.forEach(({ o, from, ms, back, age, hits, angle }, n) => {
      const r = o.r / z;
      const fixed = ['iceberg', 'vortex', 'whirlwind'].includes(o.kind);
      if (ms >= 0 && ms < SHOW) {
        const q = ms / (fixed ? 800 : 1000);
        if (q >= 1) {
          return;
        }
        if (o.kind == 'iceberg') {
          // Shattered: shards flying off and falling, fading.
          for (let j = 0; j < 9; j++) {
            const b = (j / 9) * 6.28 + rnd(n * 9 + j);
            const d = r * (0.4 + q * (1.5 + rnd(j + 40)));
            const y = Math.max(0, r * (0.4 + 2.2 * q - 3.2 * q * q));
            // prettier-ignore
            ghosts.push([rock((n + j) % 7), trs(X(from.x) + Math.cos(b) * d, y, Z(from.y) + Math.sin(b) * d, (from.r / z) * 0.32 * (1 - q * 0.4), undefined, undefined, b + q * 6, q * 5), [0.86, 0.95, 1], 1 - q * q, 0, 0.1]);
          }
        } else if (fixed) {
          // A vortex closes in foam, a whirlwind dies down.
          obstacle(from, n, X(from.x), Z(from.y), from.r / z, 1 - q, 0.2, 1 - q * 0.8);
        } else {
          // Shot out: the penguin tumbles away in the puck's direction, up and off.
          const parts: Part[] = [];
          // prettier-ignore
          penguin(parts, X(from.x) + Math.cos(angle) * q * 900, Z(from.y) + Math.sin(angle) * q * 900, from.r / z, -angle, q * 14, 700 * q * (1.2 - q), 1 - q * q, 0.15);
          ghosts.push(...parts);
        }
        return;
      }
      const ghost = ms >= 0;
      // Back in play: it pops in. A ghost beats faster and faster before it is back.
      const q = back / 300;
      const pop = ghost || q >= 1 ? 1 : 0.85 + 0.15 * q + 0.2 * Math.sin(q * 3.14);
      const p = (ms - SHOW) / (BACK - SHOW);
      const a = ghost ? 0.25 + 0.3 * (1 - ((3 * p * (1 + p)) % 1)) ** 3 : 1;
      const flash = ghost ? 0 : Math.max(0, 1 - age / (fixed ? 400 : 800)) * 0.5;
      obstacle(o, n, X(o.x), Z(o.y), r, a, flash, pop, ghost ? 0 : hits);
      if (!ghost && o.kind != 'vortex' && o.kind != 'shark') {
        blobs.push([X(o.x), Z(o.y), r * 1.3, o.kind == 'whirlwind' ? 0.45 : 0.3]);
      }
    });

    if (v.puck) {
      const { x, y, r, fast } = v.puck;
      const pr = r / z;
      if (pr > 0) {
        solid.push(
          [M.puck, trs(X(x), 0, Z(y), pr), th.puck],
          [M.cyl, trs(X(x), pr * 0.6, Z(y), pr * 0.7, 0.5, pr * 0.7), th.top],
        );
        blobs.push([X(x), Z(y), pr * 1.5, 0.45]);
      }
      // A jump (a serve, a new rink size) starts the trail again: it never spans the room.
      const [tx, tz] = [X(x), Z(y)];
      const n = trail.length;
      const off = !fast || Math.abs(tx) > w2 + 60 || Math.abs(tz) > h2;
      if (off || (n && Math.hypot(trail[n - 2] - tx, trail[n - 1] - tz) > 200)) {
        trail.length = 0;
      }
      trail.push(tx, tz);
      if (trail.length > 24) {
        trail.splice(0, 2);
      }
    }
    for (const p of v.paddles) {
      const r = p.r / z;
      mallet(p.alpha < 1 ? ghosts : solid, X(p.x), Z(p.y), r, p.color, p.alpha);
      blobs.push([X(p.x), Z(p.y), r * 1.35, 0.4 * p.alpha]);
    }

    // Genie spells: a bolt from the genie to its victim, flickering; stars turning over the
    // victim, a ring round it draining as the spell runs out.
    for (const { gx, gy, vx, vy, left, fade } of v.spells) {
      const a = 1 - fade;
      const [x0, z0, x1, z1] = [X(gx), Z(gy), X(vx), Z(vy)];
      let prev: V3 = [x0, 110, z0];
      const k = Math.floor(now / 70);
      for (let j = 1; j <= 8; j++) {
        const f = j / 8;
        const wob = j < 8 ? (rnd(k * 9 + j) - 0.5) * 70 : 0;
        const next: V3 = [
          x0 + (x1 - x0) * f + wob,
          110 - 50 * f + wob * 0.4,
          z0 + (z1 - z0) * f - wob,
        ];
        ghosts.push([M.cyl, beam(prev, next, 5), [1, 0.92, 0.4], a, 4]);
        prev = next;
      }
      for (let j = 0; j < 3; j++) {
        const t = now / 250 + (j * Math.PI * 2) / 3;
        ghosts.push([
          M.ball,
          trs(x1 + Math.cos(t) * 45, 110, z1 + Math.sin(t) * 45, 10),
          [1, 0.85, 0.3],
          1,
          4,
        ]);
      }
      const segs = Math.ceil(24 * left);
      for (let j = 0; j < segs; j++) {
        const t = (j / 24) * Math.PI * 2;
        ghosts.push([
          M.ball,
          trs(x1 + Math.cos(t) * 70, 4, z1 + Math.sin(t) * 70, 6),
          [1, 0.85, 0.3],
          0.9,
          4,
        ]);
      }
    }

    // The room: the ground and what stands on it, the table's legs, the goal slots.
    draws([[room(arena, th), I, WHITE], ...legs]);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    put(M.quad, trs(0, FLOOR + 12, 0, w2 * 1.25, 1, h2 * 1.7), [0, 0, 0.02], 0.55, 2);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    put(M.slots[1 - side][0], I, scale(th.deep, 0.55));
    put(M.slots[side][1], I, scale(th.board, 0.5), 1, th.mat);
    // The colour deep down, then what lies under the surface: reflections, what swims; the
    // surface over them. It keeps no depth, so what lies deeper than it still shows.
    gl.depthMask(false);
    put(M.quad, trs(0, LOW, 0, w2, 1, h2), th.deep, 1, 4);
    gl.depthMask(true);
    if (th.alpha < 1) {
      gl.uniform1f(U.F, 1);
      draws([...solid, ...ghosts], mirror, 0.5);
      gl.uniform1f(U.F, 0);
    }
    draws(deep);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, surface(arena));
    gl.uniform1i(U.T, 0);
    put(M.quad, trs(0, 0, 0, w2, 1, h2), [1, 1, 1], th.alpha, 1);
    gl.disable(gl.BLEND);
    put(M.cabinet, I, scale(th.board, 0.6), 1, th.mat);
    draws(solid);

    // Soft shadows, then the see-through things, the net, the puck's glow, the splash, the weather.
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    for (const [x, zz, r, a] of blobs) {
      // Round it, where it touches; then cast away from the sun.
      const [lx, ly, lz] = norm(th.at);
      const l = Math.hypot(lx, lz) / ly;
      const d = r * 0.4;
      const w: V3 = [0.02, 0.05, 0.12];
      put(M.quad, trs(x, 0.5, zz, r * 0.95), w, a * 0.8, 2);
      put(
        M.quad,
        trs(
          x - (lx / ly) * d,
          0.6,
          zz - (lz / ly) * d,
          r * (0.8 + 0.4 * l),
          1,
          r * 0.85,
          -Math.atan2(lz, lx),
        ),
        w,
        a * 1.5,
        2,
      );
    }
    draws(ghosts);
    put(M.net, trs(side ? -w2 : w2, 0, 0, 1, 1, 1, side ? 0 : Math.PI), th.net, 0.55, 4);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    if (v.puck && v.puck.r > 0) {
      const { x, y, r } = v.puck;
      const b = 0.5 + 0.5 * Math.sin(now / 400);
      // In the last toucher's colour: a light under it, brighter on a fast shot, and its trail.
      const tint = v.tint ? rgbOf(v.tint, 0.2) : undefined;
      const glow = v.puck.fast ? 0.75 : 0.25 + 0.35 * b;
      put(
        M.quad,
        trs(X(x), 1, Z(y), (r / z) * (v.puck.fast ? 4.5 : 3.2)),
        tint ?? [1, 0.8, 0.2],
        glow,
        2,
      );
      for (let i = 0; i < trail.length - 2; i += 2) {
        const q = i / trail.length;
        put(
          M.quad,
          trs(trail[i], 0.8, trail[i + 1], (r / z) * (0.5 + q)),
          tint ?? [0.16, 0.6, 0.96],
          q * 0.5,
          2,
        );
      }
    }
    for (const [x, y, q, c] of v.rings ?? []) {
      put(M.quad, trs(X(x), 1.5, Z(y), (70 + q * 170) / z), rgbOf(c, 0.3), (1 - q) ** 2, 5);
    }
    if (v.aim) {
      put(M.quad, trs(X(v.aim[0]), 1.2, Z(v.aim[1]), 85 / z), rgbOf(v.aim[2], 0.4), 0.5, 5);
    }
    if (v.splash) {
      // Let up by a vortex: a ring of foam spreading, drops flying up and falling back.
      const { x, y, q } = v.splash;
      put(M.quad, trs(X(x), 1.5, Z(y), 40 + q * 160), WHITE, (1 - q) * 0.9, 5);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (let j = 0; j < 12; j++) {
        const t = (j / 12) * Math.PI * 2;
        const d = 30 + q * (90 + rnd(j + 70) * 60);
        put(
          M.ball,
          trs(
            X(x) + Math.cos(t) * d,
            160 * q * (1 - q) * 4 * (0.6 + rnd(j)),
            Z(y) + Math.sin(t) * d,
            9,
          ),
          WHITE,
          1 - q,
          0,
          0.3,
        );
      }
    }
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    weather(arena, th, now);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  };

  /** Someone standing, 100 high, their arms apart (see arms): turned, so no edges. */
  // prettier-ignore
  const body = (css: string, id: number, medal: V3) => {
    const skin = ([[0.78, 0.55, 0.42], [0.66, 0.44, 0.3], [0.45, 0.28, 0.18], [0.27, 0.16, 0.1]] as V3[])[id % 4];
    const hair = ([[0.1, 0.06, 0.04], [0.25, 0.14, 0.07], [0.5, 0.34, 0.16], [0.04, 0.04, 0.05]] as V3[])[id % 4];
    const [shirt, dark, white]: V3[] = [scale(rgbOf(css), 0.85), [0.12, 0.15, 0.24], [0.85, 0.86, 0.88]];
    const out: Part[] = [];
    const p = (m: Mesh | number[], t: M4, c: V3, k = 11) => out.push([Array.isArray(m) ? raw(m) : m, t, c, 1, k]);
    // Torso: hips, waist, chest, shoulders, collar; flatter than wide.
    const flat = trs(0, 0, 0, 1, 1, 0.62);
    p(lathe(0, 44, 9.4, 43, 9.9, 44, 9.7, 48, 9.2, 52, 8.6, 58, 9, 64, 10.2, 70, 10.9, 75, 10.4, 79, 7.6, 82, 4, 84, 3.6, 85.5), flat, shirt);
    p(lathe(8, 41, 8.7, 44, 8.7, 47), flat, dark);
    p(lathe(4, 83, 4.3, 85.3, 3.6, 85.6), trs(0, 0, 0, 1, 1, 0.8), white);
    p(lathe(3.1, 80, 2.8, 85, 3, 90), I, skin);
    for (const e of [-1, 1]) {
      p(tube([[e * 4.5, 44.5, 0], [e * 4.7, 40, 0.4], [e * 5, 28, 0.8], [e * 5.2, 16, -0.4], [e * 5.3, 6, -0.6], [e * 5.3, 4, -0.4]], [4.3, 4.7, 3.8, 3.3, 2.7, 2.9], 14), I, dark);
      p(M.ball, trs(e * 5.6, 2.3, 2, 2.7, 2.4, 6, e * 0.15), white);
      p(M.ball, trs(e * 5.6, 0.9, 2, 2.9, 1, 6.3, e * 0.15), [0.6, 0.08, 0.08]);
      p(M.ball, trs(e * 10.2, 78, 0, 3.9, 4, 3.8), shirt);
      // The face: ears, eyes under their brows.
      p(M.ball, trs(e * 4.7, 92.5, -0.2, 0.8, 1.6, 1.1), skin);
      p(M.ball, trs(e * 1.85, 93.4, 4.35, 0.95, 0.62, 0.6), white);
      p(M.ball, trs(e * 1.8, 93.4, 4.75, 0.48, 0.5, 0.35), [0.08, 0.05, 0.03]);
      p(tube([[e * 0.9, 94.9, 5], [e * 2, 95.3, 4.85], [e * 3.1, 94.8, 4.2]], [0.2, 0.32, 0.12], 6), I, hair);
      // The ribbon down to the medal.
      p(M.cyl, beam([e * 3.8, 83.6, 2], [e * 3.4, 78, 6.2], 0.75), [0.6, 0.05, 0.08]);
      p(M.cyl, beam([e * 3.4, 78, 6.2], [0, 68, 6.9], 0.75), [0.6, 0.05, 0.08]);
    }
    p(M.ball, trs(0, 93.5, 0, 4.7, 6, 5.1), skin);
    p(M.ball, trs(0, 89.8, 0.7, 3.7, 3.4, 4), skin);
    p(tube([[0, 94, 4.7], [0, 92.4, 5.7], [0, 91.4, 5.9], [0, 91, 5]], [0.45, 0.65, 0.85, 0.4], 8), I, skin);
    p(tube([[-1.7, 89.6, 4.2], [-0.8, 88.9, 4.75], [0.8, 88.9, 4.75], [1.7, 89.6, 4.2]], [0.15, 0.42, 0.42, 0.15], 6), I, [0.75, 0.55, 0.5]);
    p(M.ball, trs(0, 96, -1.1, 5.1, 5.1, 5.2), hair);
    p(M.ball, trs(id & 1 ? 1.5 : -1.5, 99, 1.6, 3.9, 2, 3), hair);
    p(M.cyl, trs(0, 65.4, 6.6, 3.1, 0.9, 3.1, 0, Math.PI / 2), medal, 13);
    p(M.cyl, trs(0, 65.4, 7.2, 2.4, 0.5, 2.4, 0, Math.PI / 2), scale(medal, 0.8), 13);
    return bake(out);
  };
  /** An arm from its shoulder by the elbow e to the hand h: sleeve, skin, a fist and its thumb. */
  const arm = (out: Part[], B: M4, a: V3, e: V3, h: V3, css: string, id: number) => {
    const skin = (
      [
        [0.78, 0.55, 0.42],
        [0.66, 0.44, 0.3],
        [0.45, 0.28, 0.18],
        [0.27, 0.16, 0.1],
      ] as V3[]
    )[id % 4];
    const p = (m: Mesh, t: M4, c: V3) => out.push([m, mul(B, t), c, 1, 11]);
    const m = a.map((k, i) => k + (e[i] - k) * 0.62) as V3;
    p(M.limb, beam(a, m, 3.8), scale(rgbOf(css), 0.85));
    p(M.limb, beam(a, e, 2.8), skin);
    p(M.ball, trs(...e, 2.25), skin);
    p(M.limb, beam(e, h, 2.35), skin);
    p(M.ball, trs(h[0], h[1] + 1.6, h[2], 2.2, 2.9, 2), skin);
    p(M.ball, trs(h[0] * 0.95, h[1] + 2, h[2] + 1.6, 0.9, 1.8, 0.9), skin);
  };
  /** What the rest of the crowd wears. */
  const DRAB = ['#4a5068', '#8a8f9c', '#2c3040', '#6b5548', '#b9b5aa'];
  const MEDALS: V3[] = [
    [1, 0.72, 0.2],
    [0.78, 0.8, 0.84],
    [0.75, 0.42, 0.2],
  ];
  /** What stands still at the podium: the steps, the stands and their crowd, the lights' rig. */
  let hall: { key: string; still: Mesh; far: Mesh; crowd: Mesh; people: Mesh[] } | undefined;
  /** Where the floodlights hang. */
  const LAMPS = [-2300, -800, 800, 2300].map((x): V3 => [x, 2550, -900]);

  const podium = ({ now, top, crowd }: Podium3D) => {
    const th = THEMES.podium;
    const key = top.map(r => r.id + r.color) + '|' + crowd;
    if (hall?.key != key) {
      const [still, far]: Part[][] = [[], []];
      const steps: number[] = [];
      STEPS.forEach(([x, h], i) => {
        const z = i ? 0 : 40;
        box(steps, x - SW / 2, 0, z - SD / 2, x + SW / 2, h, z + SD / 2, 12);
        // A band in the medal's metal, a line of light under it.
        still.push(
          [
            raw(
              box(
                [],
                x - SW / 2 + 1,
                h - 62,
                z + SD / 2 - 5,
                x + SW / 2 - 1,
                h - 26,
                z + SD / 2 + 5,
              ),
            ),
            I,
            MEDALS[i],
            1,
            13,
          ],
          [
            raw(box([], x - SW / 2 + 1, 14, z + SD / 2, x + SW / 2 - 1, 24, z + SD / 2 + 4)),
            I,
            [0.55, 0.8, 1],
            1,
            4,
          ],
        );
      });
      still.push([raw(steps), I, [0.8, 0.82, 0.86]]);
      const pts: number[] = [];
      for (let j = 0; j < 17; j++) {
        const [y, z] = [330 + j * 150, -2100 - j * 230];
        far.push([M.brick, trs(0, y - 150, z, 9000, 80, 130), [0.05, 0.06, 0.1]]);
        for (let i = 0; i < 92; i++) {
          const n = j * 92 + i;
          if (rnd(n) < 0.07) {
            continue;
          }
          const x = (i - 45.5) * 128 + (rnd(n + 1) - 0.5) * 60;
          const c = rgbOf(crowd[Math.floor(rnd(n + 2) * crowd.length * 2.6)] ?? DRAB[n % 5]);
          pts.push(x, y + 40, z, 145, 45 * rnd(n + 4) ** 2, rnd(n + 3), ...scale(c, 0.75), 10);
        }
      }
      // The boards of light in front of the stands, the rig and its lamps.
      far.push([M.brick, trs(0, 120, -1800, 9000, 120, 20), [0.1, 0.3, 0.75], 1, 12]);
      for (const [y, z] of [
        [2640, -900],
        [2760, -1010],
        [2760, -790],
      ]) {
        far.push([M.cyl, beam([-6000, y, z], [6000, y, z], 16), [0.3, 0.32, 0.36], 1, 13]);
      }
      for (let i = 0; i < 60; i++) {
        const [a, x] = [i % 2 ? 1 : -1, i * 200 - 6000];
        far.push([
          M.cyl,
          beam([x, 2640, -900], [x + 200, 2760, -900 + a * 110], 9),
          [0.3, 0.32, 0.36],
          1,
          13,
        ]);
      }
      for (const [x, y, z] of LAMPS) {
        for (let i = 0; i < 8; i++) {
          far.push([
            M.ball,
            trs(x - 105 + (i % 4) * 70, y - (i >> 2) * 70, z + 40, 27),
            [1, 0.98, 0.9],
            1,
            4,
          ]);
        }
        far.push([M.brick, trs(x, y - 35, z, 150, 80, 30), [0.06, 0.06, 0.08]]);
      }
      hall = {
        key,
        still: bake(still),
        far: bake(far),
        crowd: mesh(pts, gl.POINTS, true),
        people: top.map((r, i) => body(r.color, r.id, MEDALS[i])),
      };
    }
    const { still, far, people } = hall;
    const solid: Part[] = [[still, I, WHITE]];
    top.forEach(({ id, color }, i) => {
      const [x, h] = STEPS[i];
      const w = Math.sin(now / 190 + i * 2);
      // The winner bounces, the cup held up; the others wave with their outer arm.
      const y = h + (i ? 0 : Math.abs(Math.sin(now / 260)) * 26);
      const B = trs(x, y, i ? 0 : 40, 9.2, 9.2, 9.2, (i ? (i == 1 ? 0.22 : -0.22) : 0) + w * 0.03);
      solid.push([people[i], B, WHITE]);
      for (const e of [-1, 1]) {
        const a: V3 = [e * 10.8, 78, 0];
        if (!i) {
          arm(solid, B, a, [e * 14.5, 92, 3], [e * 5.4, 107, 4], color, id);
        } else if (e == (i == 1 ? -1 : 1)) {
          arm(solid, B, a, [e * 20, 86, 3], [e * (20 + w * 4), 102, 5], color, id);
        } else {
          arm(solid, B, a, [e * 14, 63, -1.5], [e * 13, 49.5, 2.5], color, id);
        }
      }
      if (!i) {
        const c = mul(B, trs(0, 104, 4, 1));
        solid.push([M.cup, c, [1, 0.72, 0.2], 1, 13]);
        for (const e of [-1, 1]) {
          solid.push([M.ear, mul(c, trs(0, 0, 0, e, 1, 1)), [1, 0.72, 0.2], 1, 13]);
        }
      }
    });
    // Confetti, each piece tumbling as it drifts down.
    const paper: Part[] = [];
    for (let i = 0; i < 130; i++) {
      const x = (rnd(i) - 0.5) * 4600 + Math.sin(now / 900 + i) * 90;
      const y = 2700 - ((rnd(i + 200) * 2700 + now * (0.16 + 0.12 * rnd(i + 300))) % 2700);
      paper.push([
        M.quad,
        trs(x, y, rnd(i + 400) * 2100 - 1100, 17, 1, 11, now / 500 + i, now / 230 + i * 2),
        rgbOf(crowd[i % crowd.length] ?? '#fc3', 0.1),
      ]);
    }

    shadows(th, solid, 1900, 700);
    cast = '';
    // A long lens, the podium a little left of the middle: the points go on its right.
    // It all stays in on a tall canvas (see frame in index.ts: the same W × CH box).
    const aspect = canvas.width / canvas.height;
    const focal = 3.9 * Math.min(1, (aspect * CH) / W);
    const eyes = look([330, 1250, 5200], [330, 1010, 0], focal, aspect);
    begin(th, now, { ...cam, VP: eyes.PV, eye: [330, 1250, 5200] });
    gl.uniform1f(U.F, 1);
    draws([...solid, [far, I, WHITE]], mirror);
    gl.uniform1f(U.F, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    put(M.quad, trs(0, 0, 0, 9000), WHITE, 0.8, 6);
    gl.disable(gl.BLEND);
    draws([[far, I, WHITE], ...solid, ...paper]);
    gl.uniform1f(U.Z, canvas.height * focal);
    put(hall.crowd, I, WHITE);
    gl.uniform1f(U.Z, 0);
    // The floodlights' beams, sweeping slowly.
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    LAMPS.forEach(([x, y, z], j) => {
      const to: V3 = [x * 0.3 + Math.sin(now / 1800 + j * 1.7) * 700, 0, 200];
      put(M.beam, beam([x, y, z], to, 110), [0.75, 0.85, 1], 0.2, 15);
      put(M.quad, trs(x, y - 35, z + 80, 420, 1, 420, 0, Math.PI / 2), [0.8, 0.88, 1], 0.55, 2);
    });
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    return (x: number, y: number, z: number): [number, number] => {
      const [cx, cy] = clip(eyes.PV, [x, y, z]);
      return [(cx + 1) / 2, (1 - cy) / 2];
    };
  };

  return {
    draw,
    podium,
    resize,
    side(team) {
      if (team != side) {
        side = team;
        resize(...last);
      }
    },
    unproject: (fx, fy, h, size) =>
      unproject(cam, fx, fy, h).map(v => v * size) as [number, number],
    project: (x, y, h, size) => project(cam, x / size, y / size, h),
    destroy() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
};
