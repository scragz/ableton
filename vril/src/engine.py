"""Original GenExpr implementation of the eighteen algorithm descriptions
(launch set + the firmware-0006 set). No firmware, samples, or external wavetables.

Gen-side Params are prefixed `v_` so no name shadows a gen~ operator
(`mix`, `rate`, `gate` are operators). Locals avoid operator names for the same reason;
scripts/check_dsp.cjs checks this against Live's bundled operators.json.
"""
from parameters import P

STEPPED = {'algorithm', 'playmode', 'modsource', 'randscope'}
# Just ratios in semitones for the 18th algorithm's cluster snapping.
JI = [0, 1.117, 2.039, 3.156, 3.863, 4.980, 5.825, 7.020, 8.137, 8.844, 9.688, 10.883, 12]
MAJOR = [0, 2, 4, 5, 7, 9, 11, 12]
DMAX = 1048576          # main delay lines: 8 s * 1.28 tap spread at 96 kHz fits
DREAD = DMAX - 8


def nearest_fn(name, table):
    """Stateless nearest-neighbour snap within an octave, same scale above and below the root."""
    body = ''.join(f'best=abs(rem-{c})<abs(rem-best)?{c}:best; ' for c in table[1:])
    return f'{name}(x) {{ oc=floor(x/12); rem=x-oc*12; best=0; {body}return oc*12+best; }}\n'


FUNCS = r'''
// Smooth procedural waves: harmonic sum suppresses partials near Nyquist.
hash(x) { return fract(sin(x*12.9898+78.233)*43758.5453); }
randscan(x,salt) { a=floor(x); t=fract(x); t=t*t*(3-2*t); return mix(hash(a+salt),hash(a+1+salt),t); }
random2(x,y,salt) { a=floor(x); b=floor(y); t=fract(x); u=fract(y); t=t*t*(3-2*t); u=u*u*(3-2*u); return mix(mix(hash(a+b*37+salt),hash(a+1+b*37+salt),t),mix(hash(a+(b+1)*37+salt),hash(a+1+(b+1)*37+salt),t),u); }
vrilwave(p,shape,colorSet,freq) {
    acc=0; norm=0;
    for(k=1;k<=12;k+=1) {
        pulse=(k%2)*2/pow(k,1.2);
        saw=(1-2*(k%2==0))/k;
        sine=(k==1);
        wt=mix(mix(pulse,saw,min(1,shape*2)),sine,max(0,shape*2-1));
        color=mix(1,0.3+randscan(colorSet*9,k*17)*1.4,colorSet);
        band=1-smoothstep(samplerate*.35,samplerate*.47,k*abs(freq));
        acc+=sin(p*twopi*k)*wt*color*band; norm+=abs(wt)*band;
    }
    return acc/max(1,norm*.7);
}
// Topology-preserving state variable filter: stable under coefficient changes.
tone(x,hz,res,shape) {
    History z1(0); History z2(0);
    g=tan(pi*clamp(hz,20,samplerate*.38)/samplerate);
    k=2-1.85*clamp(res,0,1); a=1/(1+g*(g+k));
    v1=a*(z1+g*(x-z2)); v2=z2+g*v1;
    z1=fixdenorm(2*v1-z1); z2=fixdenorm(2*v2-z2);
    hp=x-k*v1-v2;
    return shape<0?mix(v2,v1,min(1,-shape)):mix(v2,hp,shape);
}
// Same SVF as a unity-peak band-pass resonator (k*v1), for the filterbank generator.
reso(x,hz,q) {
    History z1(0); History z2(0);
    g=tan(pi*clamp(hz,10,samplerate*.45)/samplerate);
    k=1/max(.5,q); a=1/(1+g*(g+k));
    v1=a*(z1+g*(x-z2)); v2=z2+g*v1;
    z1=fixdenorm(2*v1-z1); z2=fixdenorm(2*v2-z2);
    return v1*k;
}
notch(x,hz,rr) {
    History x1(0); History x2(0); History y1(0); History y2(0);
    c=cos(twopi*clamp(hz,30,samplerate*.4)/samplerate);
    y=(1+rr)*.5*(x-2*c*x1+x2)+2*rr*c*y1-rr*rr*y2;
    x2=x1; x1=x; y2=y1; y1=fixdenorm(y); return y;
}
// Two allpass branches form a quadrature pair for single-sideband shifting.
ap2(x,c) { History x1(0); History x2(0); History y1(0); History y2(0);
    y=c*(x+y2)-x2; x2=x1; x1=x; y2=y1; y1=y; return y; }
qshift(x,phase) {
    History previous(0);
    qa=ap2(ap2(ap2(ap2(x,.161758),.733029),.94535),.990598);
    qb=ap2(ap2(ap2(ap2(x,.479401),.876218),.976599),.9975);
    y=qa*cos(phase*twopi)-previous*sin(phase*twopi); previous=qb; return y;
}
// First-order allpass (dispersor, phaser). |H|=1 for |c|<1.
ap1(x,c) { History ax1(0); History ay1(0); y=c*(x-ay1)+ax1; ax1=x; ay1=fixdenorm(y); return y; }
apcoef(hz) { t=tan(pi*clamp(hz,20,samplerate*.45)/samplerate); return (t-1)/(t+1); }
slew(x,c) { History sv(0); sv=fixdenorm(sv+(x-sv)*c); return sv; }
// Comb-swarm loop filter: one-pole low-pass into one-pole high-pass, gain <= 1 at every frequency.
combfilt(x,cellv) {
    History lp(0); History hpz(0);
    lcut=cellv<0?18000*pow(2,cellv*6.5):18000;
    hcut=cellv>0?20*pow(2,cellv*7.2):20;
    lc=1-exp(-twopi*min(lcut,samplerate*.45)/samplerate); hc=1-exp(-twopi*hcut/samplerate);
    lp=fixdenorm(lp+(x-lp)*lc); hpz=fixdenorm(hpz+(lp-hpz)*hc); return lp-hpz;
}
degsemi(d) { oc=floor(d/7); idx=d-oc*7;
    return oc*12+(idx<.5?0:idx<1.5?2:idx<2.5?4:idx<3.5?5:idx<4.5?7:idx<5.5?9:11); }
'''


def pan_sum(prefix_sig, n, lname='left', rname='right'):
    s = ''
    for i in range(n):
        s += f'{lname}+={prefix_sig(i)}*sqrt(1-(.5+{(i % 2) * 2 - 1}*width*.45)); {rname}+={prefix_sig(i)}*sqrt(.5+{(i % 2) * 2 - 1}*width*.45);\n'
    return s


def bank1():
    s = 'if(aid<9) {\n'
    for i in range(6):
        s += f'old{i}=prev{i};\n'
    for i in range(6):
        prev = (i + 1) % 6
        s += f'''
// Oscillator {i+1}: each cluster position has its own pitch AND wave pair.
cl{i}=random2(m*7,se*20,{i*19+11})*2-1;
pair{i}=random2(m*7,se*20,{i*23+71});
off{i}=({i}/3-0.5)*sp*24;
if(aid>=3 && aid<=5) {{off{i}+=abs(sp)*(randscan(se*20,{i*31+5})-.5)*12;}}
if(cluster) {{off{i}=cl{i}*abs(sp)*36;}}
if(aid==6) {{off{i}=snapmajor(off{i});}}
if(aid==0) {{off{i}={0 if i==0 else 1}*sp*24;}}
if(aid==1) {{off{i}=({1 if i==0 else 0})*sp*24;}}
partner{i}=aid<2?old{1 if i==0 else 0}:(aid==2?old{prev}:old{(i+1)%4});
xmod{i}=aid==0?-wneg*partner{i}*3:(aid==1?0:wpos*partner{i}*3);
fr{i}=clamp(fq*pow(2,off{i}/12+xmod{i}),.1,samplerate*.38);
ph{i}=wrap(ph{i}+fr{i}/samplerate,0,1);
pm{i}=wneg*partner{i}*.45;
if(aid==0||aid==3) {{pm{i}=0;}}
if(aid==2) {{pm{i}=wneg*old{i}*.7;}}
if(aid==1) {{pm{i}=abs(w)*(partner{i}+({1 if i==0 else -1}*w>0?old{i}:0))*.75;}}
shape{i}=cluster?pair{i}:clamp(m+sneg*(randscan(se*20,{i+3})-.5),0,1);
if(aid==0) {{shape{i}={"m" if i==0 else "sc"};}}
p{i}=wrap(ph{i}+pm{i}+(aid==2?noise()*fpos*.018*lowf:0),0,1);
wav{i}=vrilwave(p{i},shape{i},aid==0?0:sc,fr{i});
o{i}=mix(wav{i},sin(twopi*p{i}),aid==2);
if(aid==3) {{crush{i}=wneg*lowf; bits{i}=pow(2,16-crush{i}*14); o{i}=mix(o{i},round(o{i}*bits{i})/bits{i},crush{i});}}
if(aid==5) {{o{i}=sin(o{i}*(1+fpos*8));}}
if(aid==0 && {i}==0) {{o{i}=mix(o{i},o{i}*old1,wpos);}}
if(aid==2) {{o{i}=mix(o{i},o{i}*partner{i},sc);}}
prev{i}=o{i};
active{i}=aid<2?{1 if i==0 else 0}:(aid==2?1:{1 if i<4 else 0});
left+=o{i}*sqrt(1-(.5+{(i%2)*2-1}*width*.45))*active{i}; right+=o{i}*sqrt(.5+{(i%2)*2-1}*width*.45)*active{i};
'''
    s += 'count=aid<2?1:(aid==2?6:4);\nleft/=sqrt(count)*1.8; right/=sqrt(count)*1.8;\n}\n'
    return s


def bank2():
    s = ''
    # 10: filterbank feedback structure with comb swarm (generator half).
    s += '''
// 10 Filterbank: four self-oscillating band-pass resonators; tanh in each loop bounds them.
if(aid==9) {
a9_q=4+12*(1-abs(w));
a9_g=2.5+wneg*2;
a9_nz=.004+wneg*.06;
a9_cf=tanh(combfb*(1+wpos*4))*wpos*.7;
'''
    for i in range(4):
        s += f'''a9_hz{i}=fq*pow(2,(({i}/1.5-1)*sp*24+(random2(m*7,se*20,{i*29+3})*2-1)*12)/12);
fy{i}=reso(tanh(fy{i}*a9_g)+noise()*a9_nz+a9_cf,a9_hz{i},a9_q);
'''
    s += pan_sum(lambda i: f'fy{i}', 4) + 'left*=.5; right*=.5;\n}\n'

    # 11: granular oscillator cluster.
    s += '''
// 11 Grain cluster: each period is one windowed grain of a wave at a cluster formant ratio.
if(aid==10) {
'''
    for i in range(4):
        s += f'a10_o{i}=prev{i};\n'
    for i in range(4):
        nx = (i + 1) % 4
        s += f'''a10_cl{i}=random2(m*7,se*20,{i*19+11})*2-1;
a10_pr{i}=random2(m*7,se*20,{i*23+71});
a10_fr{i}=clamp(fq*pow(2,a10_cl{i}*sp*3),.1,samplerate*.38);
ph{i}=wrap(ph{i}+a10_fr{i}/samplerate,0,1);
a10_gs{i}=pow(ph{i},1+wneg*3);
a10_wn{i}=sin(pi*a10_gs{i});
a10_fm{i}=(1+random2(m*5,se*20,{i*13+101})*3)*pow(2,wpos*2*a10_o{nx});
a10_w{i}=vrilwave(wrap(a10_gs{i}*a10_fm{i},0,1),a10_pr{i},sc,a10_fr{i}*a10_fm{i})*a10_wn{i}*a10_wn{i};
prev{i}=a10_w{i};
'''
    s += pan_sum(lambda i: f'a10_w{i}', 4) + '''left*=.55; right*=.55;
// Fuse CW: comb tuned to the fundamental, mixed into the generator.
a10_cl=clamp(samplerate/fq,2,32760);
a10_cy0=c0.read(a10_cl,interp="cubic"); a10_cy1=c1.read(clamp(a10_cl*1.005,2,32760),interp="cubic");
cw0=tanh(left+a10_cy0*.75); cw1=tanh(right+a10_cy1*.75);
left=mix(left,a10_cy0*.5,fpos*.6); right=mix(right,a10_cy1*.5,fpos*.6);
}
'''
    # 12: 0 Hz carrier.
    s += '''
// 12 0 Hz carrier: a wave read at a fixed phase (Scan); oscillators only move that phase.
// Warp at noon keeps a quarter of the primary depth so the neutral setting is not silent.
if(aid==11) {
ph0=wrap(ph0+fq/samplerate,0,1);
ph1=wrap(ph1+clamp(fq*pow(2,sp),.1,samplerate*.38)/samplerate,0,1);
a11_p=sin(twopi*ph0); a11_s=sin(twopi*ph1);
a11_dp=.25*(1-wpos)+.75*wneg; a11_ds=wpos;
a11_cp=wrap(sc+a11_dp*a11_p*.5+a11_ds*a11_s*.5+wneg*.45*prev2,0,1);
a11_c=vrilwave(a11_cp,m,se,fq*(1+6*(a11_dp+a11_ds)));
a11_cr=vrilwave(wrap(a11_cp+width*.03,0,1),m,se,fq*(1+6*(a11_dp+a11_ds)));
prev0=a11_p; prev1=a11_s; prev2=a11_c;
left=a11_c*.8; right=a11_cr*.8;
}
'''
    # 13: phase-coupled sine cluster.
    s += '''
// 13 Phase-coupled sines: each oscillator is pulled toward its neighbour's phase (Kuramoto-style).
if(aid==12) {
'''
    for i in range(6):
        s += f'a12_o{i}=prev{i};\n'
    for i in range(6):
        nx, pv = (i + 1) % 6, (i + 5) % 6
        s += f'''a12_cl{i}=random2(m*7,se*20,{i*19+11})*2-1;
a12_pr{i}=random2(m*7,se*20,{i*23+71});
a12_fr{i}=clamp(fq*pow(2,a12_cl{i}*sp*3+wpos*3*(a12_o{nx}+.5*a12_o{pv}*a12_o{i})),.1,samplerate*.38);
ph{i}=wrap(ph{i}+a12_fr{i}*(1+.04*sin(twopi*(ph{nx}-ph{i})))/samplerate,0,1);
a12_p{i}=wrap(ph{i}+wneg*a12_o{nx}*.45,0,1);
a12_w{i}=sin(twopi*a12_p{i}+a12_pr{i}*1.5*sin(twopi*a12_p{i}));
prev{i}=a12_w{i};
'''
    s += pan_sum(lambda i: f'a12_w{i}', 6) + 'left/=sqrt(6)*1.8; right/=sqrt(6)*1.8;\n}\n'

    # 14: sine drive notch stack.
    s += '''
// 14 Drive notch: driven sine -> Scan waveshaper/rectifier -> four Morph-scanned notches.
if(aid==13) {
a13_sf=clamp(fq*pow(2,sp*2),.1,samplerate*.38);
ph1=wrap(ph1+a13_sf/samplerate,0,1);
a13_s=sin(twopi*ph1);
ph0=wrap(ph0+clamp(fq*pow(2,wneg*3*a13_s),.1,samplerate*.38)/samplerate,0,1);
a13_x=sin(twopi*ph0+wpos*a13_s*3.5);
nlp=fixdenorm(nlp+(noise()-nlp)*(1-exp(-twopi*25/samplerate)));
a13_gn=1+fneg*14*(1+clamp(nlp*40,-.9,1.5))+fpos*14;
a13_y=fneg>=fpos?tanh(a13_x*a13_gn):clamp(a13_x*a13_gn,-1,1);
a13_z=mix(a13_y,sin(a13_y*2.6),clamp(sc*3,0,1));
a13_z=mix(a13_z,max(a13_z,0)*1.6-.3,clamp(sc*3-1,0,1));
a13_z=mix(a13_z,abs(a13_z)*2-1,clamp(sc*3-2,0,1));
'''
    for k in range(4):
        s += f'a13_z=notch(a13_z,fq*pow(2,m*4+{k*.65}+(randscan(se*20,{k*7+3})-.5)*1.5),.985);\n'
    s += 'prev0=a13_s;\nleft=a13_z*.7; right=a13_z*.7;\n}\n'

    # 15: in/harmonic additive.
    s += '''
// 15 In/harmonic: twelve partials. Span CW slides all -> odd harmonics, CCW stretches them inharmonic.
if(aid==14) {
a14_c=1+m*11; a14_l=0; a14_r=0; a14_n=0;
'''
    for i in range(12):
        s += f'a14_o{i}=prev{i};\n'
    for i in range(12):
        k, pv = i + 1, (i + 11) % 12
        s += f'''a14_rt{i}=mix({k},{2*k-1},spos)*pow({k},sneg*.4)+sneg*(randscan(se*20,{i*13+1})-.5)*{k*.25};
a14_fr{i}=fq*a14_rt{i}*pow(2,wpos*2*a14_o{pv});
ph{i}=wrap(ph{i}+min(a14_fr{i},samplerate*.49)/samplerate,0,1);
a14_d{i}=({k}-a14_c)/2.2;
a14_a{i}=(.15+exp(-a14_d{i}*a14_d{i}))/{k**.5:.6f}*mix(1,randscan(sc*12,{i*17+5})*2,sc)*(1-smoothstep(samplerate*.38,samplerate*.46,a14_fr{i}));
a14_w{i}=sin(twopi*(ph{i}+wneg*a14_o{pv}*.4));
prev{i}=a14_w{i};
a14_l+=a14_w{i}*a14_a{i}*{1 if i%2==0 else .55}; a14_r+=a14_w{i}*a14_a{i}*{.55 if i%2==0 else 1}; a14_n+=a14_a{i};
'''
    s += 'left=a14_l/max(1,a14_n)*1.4; right=a14_r/max(1,a14_n)*1.4;\n}\n'

    # 16: diatonic chord scan.
    s += '''
// 16 Diatonic chords: Morph steps I vi IV V ii iii vii; voices are root/3rd/5th/7th on one major scale.
if(aid==15) {
a15_ci=floor(m*6.999);
a15_rt=a15_ci<.5?0:a15_ci<1.5?5:a15_ci<2.5?3:a15_ci<3.5?4:a15_ci<4.5?1:a15_ci<5.5?2:6;
a15_wv=(w+1)*.5;
a15_sl=1-exp(-1/(samplerate*.012));
'''
    for i in range(4):
        octv = '0' if i == 0 else f'12*(floor(randscan(se*20,{i*7+2})*2.999)-1)'
        s += f'''a15_st{i}=slew(degsemi(a15_rt+{2*i}+floor({i}*sp*3+.5))+{octv},a15_sl);
a15_fr{i}=clamp(fq*pow(2,a15_st{i}/12),.1,samplerate*.38);
ph{i}=wrap(ph{i}+a15_fr{i}/samplerate,0,1);
a15_o{i}=vrilwave(ph{i},a15_wv,se,a15_fr{i});
'''
    s += pan_sum(lambda i: f'a15_o{i}', 4) + 'left/=3.6; right/=3.6;\n'
    s += 'a15_ps=.5+.5*sin(twopi*lfo); a15_pl=left; a15_pr=right;\n'
    for k in range(4):
        s += f'a15_c{k}=250*pow(2,a15_ps*2+{k}*(.4+sc*1.6));\n'
        s += f'a15_pl=ap1(a15_pl,apcoef(a15_c{k})); a15_pr=ap1(a15_pr,apcoef(a15_c{k}*1.1));\n'
    s += 'left=(left+a15_pl)*.7; right=(right+a15_pr)*.7;\n}\n'

    # 17: sine swarm.
    s += '''
// 17 Sine swarm: six sines, pair phase modulation, per-oscillator Scan volume.
if(aid==16) {
'''
    for i in range(6):
        s += f'a16_o{i}=prev{i};\n'
    for i in range(6):
        s += f'''a16_cl{i}=random2(m*7,se*20,{i*19+11})*2-1;
a16_fr{i}=clamp(fq*pow(2,(a16_cl{i}*sp*24+(hash({i*7+3})-.5)*.15)/12+wpos*2.5*a16_o{(i+1)%6}),.1,samplerate*.38);
ph{i}=wrap(ph{i}+a16_fr{i}/samplerate,0,1);
a16_w{i}=sin(twopi*(ph{i}+wneg*a16_o{i ^ 1}*.5))*mix(1,randscan(sc*12,{i*19+4})*1.6,sc);
prev{i}=a16_w{i};
'''
    s += pan_sum(lambda i: f'a16_w{i}', 6) + 'left/=sqrt(6)*1.8; right/=sqrt(6)*1.8;\n}\n'

    # 18: new cluster, just-intonation snapped.
    s += '''
// 18 JI cluster: cluster offsets drawn toward the nearest just interval.
if(aid==17) {
'''
    for i in range(4):
        s += f'a17_o{i}=prev{i};\n'
    for i in range(4):
        nx = (i + 1) % 4
        s += f'''a17_raw{i}=(random2(m*7,se*20,{i*37+13})*2-1)*sp*36;
a17_pr{i}=random2(m*7,se*20,{i*41+29});
a17_fr{i}=clamp(fq*pow(2,mix(a17_raw{i},snapji(a17_raw{i}),.85)/12+wpos*a17_o{nx}*3),.1,samplerate*.38);
ph{i}=wrap(ph{i}+a17_fr{i}/samplerate,0,1);
a17_w{i}=vrilwave(wrap(ph{i}+wneg*a17_o{nx}*.45,0,1),a17_pr{i},sc,a17_fr{i});
prev{i}=a17_w{i};
'''
    s += pan_sum(lambda i: f'a17_w{i}', 4) + 'left/=3.6; right/=3.6;\n}\n'
    return s


def processors():
    rd = lambda line, t: f'{line}.read(clamp({t},4,{DREAD}),interp="cubic")'
    s = f'''
// ---- processors. Every delay is written exactly once per sample, at top level, below.
base=tm*.001*samplerate;
w1=0; w2=0; w3=0; w4=0; wetL=0; wetR=0; apc=0;
audiomod=(aid==1||aid==5)?fneg*.018*samplerate*prev0:(aid==11?fmodsig*.01*samplerate:0);
proc=aid==9?1:(aid==10?2:(aid==12?3:0));
feedback=min(.985,abs(s_feed)*.00985);
shiftHz=sign(s_cell)*pow(abs(s_cell)*.01,2)*1400;
shiftphase=wrap(shiftphase+shiftHz/samplerate,0,1);
// CELL at zero bypasses the quadrature network for a transparent neutral point.
shiftamt=min(1,abs(s_cell)*10);
if(proc==0) {{
// Dungeon / Reflekta: four lines, orthogonal (Hadamard) mixing grows diffusion with FORM.
rf=aid==1||aid==5||aid==6||aid==8||aid==11||aid==17;
tmd=aid==17?samplerate*.0021:0;
r1={rd('d1', 'base*(.43+randscan(se*20,2)*.19)+audiomod+tmd*sin(twopi*dlfo*3)')};
r2={rd('d2', 'base*(.61+randscan(se*20,7)*.23)-audiomod+tmd*sin(twopi*(dlfo*3+.25))')};
r3={rd('d3', 'base*(.79+randscan(se*20,13)*.17)+audiomod*.7+tmd*sin(twopi*(dlfo*3+.5))')};
r4={rd('d4', 'base*(1.01+randscan(se*20,19)*.27)-audiomod*.7+tmd*sin(twopi*(dlfo*3+.75))')};
density=rf?.35+fm*.65:fm;
a1=mix(r1,(r1+r2+r3+r4)*.5,density);
a2=mix(r2,(r1-r2+r3-r4)*.5,density);
a3=mix(r3,(r1+r2-r3-r4)*.5,density);
a4=mix(r4,(r1-r2-r3+r4)*.5,density);
q1=qshift(a1,shiftphase); q2=qshift(a2,shiftphase); q3=qshift(a3,shiftphase); q4=qshift(a4,shiftphase);
// Algorithm 15, FEED CCW: raw feedback, frequency shifter outside the loop on the wet output.
outside=aid==14&&s_feed<0;
feedmix=aid==14?1:(s_feed>=0?.5:1);
inloop=outside?0:shiftamt;
f1=mix(a1,mix(a1,q1,feedmix),inloop); f2=mix(a2,mix(a2,q2,feedmix),inloop);
f3=mix(a3,mix(a3,q3,feedmix),inloop); f4=mix(a4,mix(a4,q4,feedmix),inloop);
damp=.08+(1-fm)*.6;
fb1+=damp*(f1-fb1); fb2+=damp*(f2-fb2); fb3+=damp*(f3-fb3); fb4+=damp*(f4-fb4);
w1=tanh(pinL*.65+fb1*feedback); w2=tanh(pinR*.65+fb2*feedback);
w3=tanh(pinR*.45+fb3*feedback); w4=tanh(pinL*.45+fb4*feedback);
wetL=(r1+r3)*.65; wetR=(r2+r4)*.65;
if(outside) {{wetL=mix(wetL,(q1+q3)*.65,shiftamt); wetR=mix(wetR,(q2+q4)*.65,shiftamt);}}
apc=rf?.65*fm:0;
}}
if(proc==1) {{
// Comb swarm: eight combs (four per side), lengths from TIME, spread by FORM, tuned by SCAN.
// Per-comb feedback |g| <= .98 and combfilt gain <= 1, so each loop gain < 1 before tanh.
cb_base=base*.025; cb_g=clamp(s_feed*.0098,-.98,.98); cb_cell=s_cell*.01; cb_l=0; cb_r=0;
'''
    for k in range(8):
        side = 'pinL' if k < 4 else 'pinR'
        acc = 'cb_l' if k < 4 else 'cb_r'
        s += f'''cb_y{k}=c{k}.read(clamp(cb_base*pow(2,({k%4}/1.5-1)*fm*1.5+(randscan(sc*12,{k*13+7})*2-1)*.5+{(k//4)*.031}),2,32760),interp="cubic");
cw{k}=tanh({side}*.5+combfilt(cb_y{k},cb_cell)*cb_g*(1-.12*hash({k*5+1}))); {acc}+=cb_y{k};
'''
    s += f'''combfb=(cb_l+cb_r)*.125;
wetL=cb_l*.4; wetR=cb_r*.4; apc=.6*fm;
}}
if(proc==2) {{
// Grain delay: two crossfaded read heads sweep a grain period (FORM); their speed is the pitch (CELL).
// FEED CCW keeps the shifter after the loop, CW puts it inside (each repeat shifts again).
gr_sz=samplerate*(.012+fm*.19);
gr_ratio=pow(2,s_cell*.12);
gph=wrap(gph+(1-gr_ratio)/gr_sz,0,1);
gr_b=wrap(gph+.5,0,1);
gr_hL=({rd('d1', 'base+gph*gr_sz')}*sin(pi*gph)+{rd('d1', 'base+gr_b*gr_sz')}*sin(pi*gr_b))*.7071;
gr_hR=({rd('d2', 'base*1.031+gph*gr_sz')}*sin(pi*gph)+{rd('d2', 'base*1.031+gr_b*gr_sz')}*sin(pi*gr_b))*.7071;
gr_rL={rd('d1', 'base')}; gr_rR={rd('d2', 'base*1.031')};
gr_in=clamp(s_feed*.05+.5,0,1);
glpL+=.45*(mix(gr_rL,gr_hL,gr_in)-glpL); glpR+=.45*(mix(gr_rR,gr_hR,gr_in)-glpR);
w1=tanh(pinL*.7+glpL*feedback); w2=tanh(pinR*.7+glpR*feedback);
wetL=gr_hL*.8; wetR=gr_hR*.8; apc=.6*fm;
}}
if(proc==3) {{
// Dispersor: eight first-order allpasses inside the loop smear each repeat into a chirp.
ds_rL={rd('d1', 'base')}; ds_rR={rd('d2', 'base*1.043')};
ds_xL=ds_rL; ds_xR=ds_rR;
'''
    for k in range(8):
        s += f'''ds_hz{k}=180*pow(2,s_cell*.03+({k}/3.5-1)*fm*2+(randscan(sc*12,{k*11+1})*2-1));
ds_xL=ap1(ds_xL,apcoef(ds_hz{k})); ds_xR=ap1(ds_xR,apcoef(ds_hz{k}*1.07));
'''
    s += '''ds_mx=s_feed>=0?.5:0;
dlpL+=.6*(mix(ds_xL,ds_rL,ds_mx)-dlpL); dlpR+=.6*(mix(ds_xR,ds_rR,ds_mx)-dlpR);
w1=tanh(pinL*.7+dlpL*feedback); w2=tanh(pinR*.7+dlpR*feedback);
wetL=ds_xL*.8; wetR=ds_xR*.8; apc=.65*fm;
}
'''
    return s


def code():
    s = FUNCS + nearest_fn('snapmajor', MAJOR) + nearest_fn('snapji', JI)
    for p in P:
        s += f"Param v_{p['key']}({p['default']});\n"
    s += f'''Param v_note(48); Param v_gate(0); Param v_velocity(0); Param v_bend(0);
History env(0); History pitch(48); History lfo(0); History dlfo(0); History shiftphase(0);
History oldalgo(0); History transition(1);
History fb1(0); History fb2(0); History fb3(0); History fb4(0);
History glpL(0); History glpR(0); History dlpL(0); History dlpR(0);
History gph(0); History combfb(0); History nlp(0);
Delay d1({DMAX}); Delay d2({DMAX}); Delay d3({DMAX}); Delay d4({DMAX});
Delay apL(32768); Delay apR(32768); Delay chorusL(8192); Delay chorusR(8192);
'''
    for k in range(8):
        s += f'Delay c{k}(32768);\n'
    for k in range(4):
        s += f'Delay dfL{k}(4096); Delay dfR{k}(4096);\n'
    for i in range(12):
        s += f'History ph{i}({round(i * .137 % 1, 3)}); History prev{i}(0);\n'
    for i in range(4):
        s += f'History fy{i}(0);\n'
    smoothed = [p['key'] for p in P if p['key'] not in STEPPED]
    for k in smoothed:
        s += f"History s_{k}({next(p['default'] for p in P if p['key'] == k)});\n"
    s += 'sm=1-exp(-1/(samplerate*.012));\n'
    for k in smoothed:
        s += f's_{k}+=(v_{k}-s_{k})*sm;\n'
    s += '''
aid=clamp(floor(v_algorithm),0,17);
changed=aid!=oldalgo; oldalgo=aid;
transition=changed?0:min(1,transition+1/(samplerate*.02));
pitch+=(v_note-pitch)*(s_glide<1?1:1-exp(-1/(samplerate*s_glide*.001)));
target=v_playmode>0?1:v_gate*v_velocity;
env+=(target-env)*(1-exp(-1/(samplerate*.001*(target>env?s_attack:s_release))));
lfo=wrap(lfo+s_rate/samplerate,0,1);
dlfo=wrap(dlfo+.23/samplerate,0,1);
mv=v_modsource<.5?env:(v_modsource<1.5?sin(twopi*lfo):.1);
m=clamp(s_morph*.01+mv*s_mod_morph*.01,0,1);
// Basis modulation reaches four octaves at full depth; the Offset source stays a fine adjustment.
bdepth=v_modsource>1.5?.12:.48;
bas=s_basis+mv*s_mod_basis*bdepth;
fl=clamp(s_field*.01+mv*s_mod_field*.01,-1,1);
tm=clamp(s_time*pow(2,mv*s_mod_time*.04),5,8000);
fm=clamp(s_form*.01+mv*s_mod_form*.01,0,1);
fq=clamp(440*pow(2,((v_playmode>0?48:pitch)+bas+v_bend-69)/12),.1,samplerate*.22);
// Below ~20 Hz, generator discontinuities (crusher steps, phase noise) read as clicks: fade them out (gone by 5 Hz).
lowf=smoothstep(5,20,fq);
w=s_warp*.01; sp=s_span*.01; fu=s_fuse*.01; sc=s_scan*.01; se=s_seed*.01;
wneg=max(0,-w); wpos=max(0,w); fneg=max(0,-fu); fpos=max(0,fu); sneg=max(0,-sp); spos=max(0,sp);
cluster=aid==2||(aid>=6&&aid<=8);
width=spos; left=0; right=0;
cw0=0; cw1=0; cw2=0; cw3=0; cw4=0; cw5=0; cw6=0; cw7=0;
'''
    s += bank1() + bank2()
    s += '''
// ---- shared tone-shaping chain
satamt=(aid==1||(aid>=6&&aid<=11)||aid>=14)?fpos:(aid==12?fneg:0);
left=mix(left,tanh(left*(1+satamt*10)),satamt); right=mix(right,tanh(right*(1+satamt*10)),satamt);
chmix=aid==4?abs(fu):((aid==0||aid==2||(aid>=6&&aid<=8)||aid==15||aid==17)?fneg:(aid==3?fpos:0));
chorusL.write(left); chorusR.write(right);
left=mix(left,chorusL.read(samplerate*(.009+.003*sin(twopi*lfo)),interp="cubic"),chmix*.5);
right=mix(right,chorusR.read(samplerate*(.013+.004*cos(twopi*lfo)),interp="cubic"),chmix*.5);
// DC / sub-sonic guard on the generator (asymmetric shapers, windows, 0 Hz carrier).
left=dcblock(left); right=dcblock(right);
ingain=s_inputgain<=-69.99?0:pow(10,s_inputgain/20);
left=tanh(left+in1*ingain); right=tanh(right+in2*ingain);
fmodsig=aid==11?(fneg*prev0+fpos*prev1):0;
cut=clamp(2200*pow(2,fl*5+fmodsig*2),25,samplerate*.38);
fres=(aid==0||aid==3||aid==4)?fpos*.9:.12;
fshape=fl>0?fl*.8:0; if(aid==3) {fshape-=fneg;}
left=tone(left,cut,fres,fshape); right=tone(right,cut,fres,fshape);
if(aid==3) {left+=sin(ph0*twopi)*fneg*.18;right+=sin(ph0*twopi)*fneg*.18;}
left=notch(notch(left,180+randscan(se*20,34)*2600,.98),500+randscan(se*20,87)*5400,.975);
right=notch(notch(right,190+randscan(se*20,59)*2600,.98),510+randscan(se*20,113)*5400,.975);
// VCA precedes every delay structure, preserving tails after note-off.
v=env*s_vca*.01; dryL=left*v; dryR=right*v;
// Pre-processor diffusor: four allpasses per side; "modulated" sweeps their lengths slowly.
dfmix=(aid==9||aid==10||aid==14||aid==16)?fneg:(aid==12?abs(fu):(aid==17?fm*.8:0));
dfmod=(aid==12&&fu<0)?0:1;
xL=dryL; xR=dryR;
'''
    msL, msR = [4.7, 7.3, 11.9, 17.3], [5.3, 8.1, 12.7, 19.1]
    for k in range(4):
        for ch, ms, ph in (('L', msL[k], k * .25), ('R', msR[k], k * .25 + .125)):
            s += (f'dv{ch}{k}=df{ch}{k}.read(clamp(samplerate*{ms*.001:.4f}*(1+dfmod*.025*sin(twopi*(dlfo+{ph}))),2,4090),interp="cubic");\n'
                  f'dn{ch}{k}=x{ch}-.6*dv{ch}{k}; x{ch}=.6*dn{ch}{k}+dv{ch}{k}; df{ch}{k}.write(dn{ch}{k});\n')
    s += 'pinL=mix(dryL,xL,dfmix); pinR=mix(dryR,xR,dfmix);\n'
    s += processors()
    s += f'''
// Tank diffusion after every processor; Dungeon keeps it at zero (metallic taps).
aptap=aid==12?(randscan(sc*12,41)-.5)*.6:(aid==10?(randscan(se*20,43)-.5)*.6:0);
atL=apL.read(clamp(samplerate*(.003+fm*.031)*(1+aptap)+audiomod*.3,2,32760),interp="cubic");
atR=apR.read(clamp(samplerate*(.0043+fm*.037)*(1-aptap)-audiomod*.3,2,32760),interp="cubic");
azL=wetL+atL*apc; azR=wetR+atR*apc;
apL.write(fixnan(azL)); apR.write(fixnan(azR)); wetL=atL-azL*apc; wetR=atR-azR*apc;
d1.write(fixnan(w1)); d2.write(fixnan(w2)); d3.write(fixnan(w3)); d4.write(fixnan(w4));
'''
    for k in range(8):
        s += f'c{k}.write(fixnan(cw{k})); '
    s += '''
blend=clamp(s_mix*.01,0,1); gain=s_output<=-69.99?0:pow(10,s_output/20);
out1=fixnan(tanh(dcblock(dryL*cos(blend*pi*.5)+wetL*sin(blend*pi*.5))*gain))*transition;
out2=fixnan(tanh(dcblock(dryR*cos(blend*pi*.5)+wetR*sin(blend*pi*.5))*gain))*transition;
'''
    return s
