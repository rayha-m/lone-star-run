import * as THREE from 'three';

/**
 * Owns the WebGL renderer, scene, camera, lights and sky. DayNight drives
 * `setTimeOfDay`; everything else just adds objects to `scene`.
 */
export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private stars: THREE.Points;
  /** 0 = full day, 1 = full night. Read by materials that glow at night. */
  night = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.camera = new THREE.PerspectiveCamera(65, 1, 0.1, 1400);
    this.scene.fog = new THREE.Fog(0xbfd9ea, 180, 650);

    this.hemi = new THREE.HemisphereLight(0xcfe8ff, 0x6b7a4a, 1.1);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -90;
    sc.right = sc.top = 90;
    sc.near = 1;
    sc.far = 500;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    this.scene.add(this.sun, this.sun.target);

    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color('#5aa6e8') },
        horizon: { value: new THREE.Color('#cfe6f5') },
        sunDir: { value: new THREE.Vector3(0, 1, 0) },
        sunColor: { value: new THREE.Color('#fff4d0') },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top; uniform vec3 horizon; uniform vec3 sunDir; uniform vec3 sunColor;
        varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 col = mix(horizon, top, pow(h, 0.55));
          float s = max(dot(normalize(vDir), sunDir), 0.0);
          col += sunColor * (pow(s, 600.0) * 2.0 + pow(s, 12.0) * 0.25);
          if (vDir.y < 0.0) col = horizon * 0.9;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 24, 12), this.skyMat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1;
    this.scene.add(this.sky);

    const starPos: number[] = [];
    for (let i = 0; i < 900; i++) {
      const u = Math.random() * Math.PI * 2, v = Math.acos(Math.random() * 0.95);
      starPos.push(Math.sin(v) * Math.cos(u) * 900, Math.cos(v) * 900, Math.sin(v) * Math.sin(u) * 900);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    this.stars = new THREE.Points(
      sg,
      new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }),
    );
    this.stars.frustumCulled = false;
    this.scene.add(this.stars);

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * t in [0, 1): 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset.
   * Updates sun position, light colors, fog and sky.
   */
  setTimeOfDay(t: number) {
    const ang = (t - 0.25) * Math.PI * 2; // 0 at sunrise
    const elev = Math.sin(ang);
    const sunDir = new THREE.Vector3(Math.cos(ang) * 0.8, elev, 0.45).normalize();
    // day factor with soft twilight
    const day = THREE.MathUtils.smoothstep(elev, -0.12, 0.25);
    const dusk = Math.max(0, 1 - Math.abs(elev) / 0.28) * (elev > -0.2 ? 1 : 0);
    this.night = 1 - day;

    const dayTop = new THREE.Color('#4f9de6'), nightTop = new THREE.Color('#070b1c');
    const dayHor = new THREE.Color('#cfe6f5'), nightHor = new THREE.Color('#25305a'), duskHor = new THREE.Color('#f29a5c');
    const top = nightTop.clone().lerp(dayTop, day);
    const hor = nightHor.clone().lerp(dayHor, day).lerp(duskHor, dusk * 0.7);
    const u = this.skyMat.uniforms;
    u.top.value.copy(top);
    u.horizon.value.copy(hor);
    u.sunDir.value.copy(elev > -0.1 ? sunDir : sunDir.clone().negate()); // moon when sun is down
    u.sunColor.value.set(elev > -0.1 ? '#fff0c8' : '#9fb4ff').multiplyScalar(elev > -0.1 ? 1 : 0.35);
    (this.scene.fog as THREE.Fog).color.copy(hor);
    (this.stars.material as THREE.PointsMaterial).opacity = this.night * 0.9;

    const lightDir = elev > -0.05 ? sunDir : sunDir.clone().negate().setY(Math.max(0.3, -sunDir.y));
    this.sun.userData.dir = lightDir;
    this.sun.intensity = 0.7 + day * 1.55;
    this.sun.color.set('#fff1d6').lerp(new THREE.Color('#ff9a5a'), dusk * 0.6).lerp(new THREE.Color('#8ea6ff'), this.night);
    this.hemi.intensity = 1.0 + day * 0.2;
    this.hemi.color.set('#cfe8ff').lerp(new THREE.Color('#5668a8'), this.night);
    this.hemi.groundColor.set('#6b7a4a').lerp(new THREE.Color('#2c3244'), this.night);
    this.renderer.toneMappingExposure = 1.05;
  }

  /** Keep the shadow frustum and sky centered on the action. */
  follow(target: THREE.Vector3) {
    const dir = (this.sun.userData.dir as THREE.Vector3) ?? new THREE.Vector3(0.4, 1, 0.3);
    // snap to texel-ish grid to reduce shadow shimmer
    const sx = Math.round(target.x / 2) * 2, sz = Math.round(target.z / 2) * 2;
    this.sun.target.position.set(sx, 0, sz);
    this.sun.position.set(sx + dir.x * 200, dir.y * 200, sz + dir.z * 200);
    this.sky.position.copy(this.camera.position);
    this.stars.position.copy(this.camera.position);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
