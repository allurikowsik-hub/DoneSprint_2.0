import { Component, useEffect, useRef, useState } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

interface ErrorBoundaryState {
  hasError: boolean;
}

class SceneErrorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Fallback gradient renders silently so core workspace stays uninterrupted.
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

function GradientFallback() {
  return (
    <div
      className="ds-3d-layer ds-3d-fallback"
      aria-hidden="true"
    >
      <div className="ds-3d-orb ds-3d-orb-coral-tr" />
      <div className="ds-3d-orb ds-3d-orb-forest-tl" />
      <div className="ds-3d-orb ds-3d-orb-coral-mr" />
      <div className="ds-3d-orb ds-3d-orb-forest-bl" />
    </div>
  );
}

function isWebGLAvailable(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const testCanvas = document.createElement('canvas');
    const gl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    return true;
  } catch {
    return false;
  }
}

interface FloatingItem {
  mesh: THREE.Mesh;
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  baseRotX: number;
  baseRotY: number;
  baseRotZ: number;
  bobAmp: number;
  bobSpeed: number;
  phase: number;
  rotSpeedX: number;
  rotSpeedY: number;
  rotSpeedZ: number;
  parallaxFactor: number;
}

function FeatureCards3DCanvas({ onContextFailed }: { onContextFailed: () => void }) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let rafId = 0;
    let timeoutId: number | null = null;
    let renderer: THREE.WebGLRenderer | null = null;
    let pmrem: THREE.PMREMGenerator | null = null;
    let envRT: THREE.WebGLRenderTarget | null = null;
    let roomEnv: RoomEnvironment | null = null;
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      materials.push(m);
      return m;
    };

    try {
      const probeCanvas = document.createElement('canvas');
      const probeGl =
        (probeCanvas.getContext('webgl2', { antialias: true, alpha: true }) as WebGL2RenderingContext | null) ||
        (probeCanvas.getContext('webgl', { antialias: true, alpha: true }) as WebGLRenderingContext | null);

      if (!probeGl) {
        onContextFailed();
        return;
      }

      let glRendererString = '';
      try {
        const dbg = probeGl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          glRendererString = String(probeGl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '');
        }
        if (!glRendererString) {
          glRendererString = String(probeGl.getParameter(probeGl.RENDERER) || '');
        }
      } catch {
        glRendererString = '';
      }
      const isSoftwareGl = /SwiftShader|llvmpipe|Software|Subzero/i.test(glRendererString);
      const loseExt = probeGl.getExtension('WEBGL_lose_context');
      if (loseExt) loseExt.loseContext();

      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: !isSoftwareGl,
        powerPreference: isSoftwareGl ? 'default' : 'high-performance',
      });
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.shadowMap.enabled = false;

      const dpr = isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(dpr);

      const canvas = renderer.domElement;
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.position = 'absolute';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      canvas.style.pointerEvents = 'none';
      container.appendChild(canvas);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
        if (!disposed) onContextFailed();
      };
      canvas.addEventListener('webglcontextlost', handleContextLost, false);

      const scene = new THREE.Scene();

      // Subtle warm studio environment for soft claymorphic specular highlights
      pmrem = new THREE.PMREMGenerator(renderer);
      roomEnv = new RoomEnvironment();
      envRT = pmrem.fromScene(roomEnv, 0.04);
      scene.environment = envRT.texture;
      scene.environmentIntensity = 0.65;

      const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 60);
      camera.position.set(0, 0, 14.5);

      // Precision Focus Laboratory ambient studio lighting
      const hemiLight = new THREE.HemisphereLight(0xedf3f0, 0x0d1110, 0.9);
      hemiLight.position.set(0, 12, 4);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xffece2, 1.45);
      keyLight.position.set(8, 10, 10);
      scene.add(keyLight);

      const coralRimLight = new THREE.DirectionalLight(0xff733e, 0.95);
      coralRimLight.position.set(-9, -4, 6);
      scene.add(coralRimLight);

      const forestBounce = new THREE.DirectionalLight(0x2dd48a, 0.55);
      forestBounce.position.set(6, -10, 5);
      scene.add(forestBounce);

      // Subtle dark obsidian-pine & muted coral opaque materials (zero transparency overdraw)
      const forestMat = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#182420'),
          roughness: 0.38,
          metalness: 0.16,
          clearcoat: 0.36,
          clearcoatRoughness: 0.30,
          sheen: 0.22,
          sheenColor: new THREE.Color('#2DD48A'),
          sheenRoughness: 0.55,
        })
      );

      const coralMat = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#6F331E'),
          roughness: 0.34,
          metalness: 0.10,
          clearcoat: 0.44,
          clearcoatRoughness: 0.26,
          sheen: 0.20,
          sheenColor: new THREE.Color('#FF733E'),
          sheenRoughness: 0.50,
        })
      );

      const warmCreamMat = trackMat(
        new THREE.MeshPhysicalMaterial({
          color: new THREE.Color('#1A2320'),
          roughness: 0.44,
          metalness: 0.20,
          clearcoat: 0.28,
          clearcoatRoughness: 0.34,
        })
      );

      // Chunky, rounded geometries (shared to minimize draw allocations)
      const torusGeo = trackGeo(new THREE.TorusGeometry(0.95, 0.38, 28, 64));
      const miniTorusGeo = trackGeo(new THREE.TorusGeometry(0.68, 0.29, 24, 52));
      const capsuleGeo = trackGeo(new THREE.CapsuleGeometry(0.46, 1.05, 18, 32));
      const shortCapsuleGeo = trackGeo(new THREE.CapsuleGeometry(0.36, 0.62, 16, 28));
      const bigSphereGeo = trackGeo(new THREE.SphereGeometry(0.86, 36, 28));
      const smallSphereGeo = trackGeo(new THREE.SphereGeometry(0.48, 28, 22));
      const beadGeo = trackGeo(new THREE.SphereGeometry(0.28, 22, 18));

      const worldGroup = new THREE.Group();
      scene.add(worldGroup);

      // Edge-hugging anchors (in normalized camera-plane coordinates: X in [-1, 1] scaled dynamically to frustum)
      const specs: Array<{
        geo: THREE.BufferGeometry;
        mat: THREE.Material;
        nx: number;
        ny: number;
        z: number;
        rx: number;
        ry: number;
        rz: number;
        scale: number;
        bobAmp: number;
        bobSpeed: number;
        phase: number;
        rotX: number;
        rotY: number;
        rotZ: number;
        parallax: number;
      }> = [
        // Top-right playful coral torus peeking behind hero card edge
        {
          geo: torusGeo,
          mat: coralMat,
          nx: 0.90,
          ny: 0.72,
          z: -1.4,
          rx: 0.62,
          ry: -0.45,
          rz: 0.25,
          scale: 1.08,
          bobAmp: 0.22,
          bobSpeed: 0.62,
          phase: 0.0,
          rotX: 0.14,
          rotY: 0.20,
          rotZ: 0.08,
          parallax: 0.52,
        },
        // Top-right companion forest sphere
        {
          geo: smallSphereGeo,
          mat: forestMat,
          nx: 0.79,
          ny: 0.85,
          z: -0.6,
          rx: 0,
          ry: 0,
          rz: 0,
          scale: 0.92,
          bobAmp: 0.18,
          bobSpeed: 0.78,
          phase: 1.4,
          rotX: 0,
          rotY: 0.18,
          rotZ: 0,
          parallax: 0.68,
        },
        // Top-left chunky forest capsule peeking at upper corner
        {
          geo: capsuleGeo,
          mat: forestMat,
          nx: -0.92,
          ny: 0.66,
          z: -1.8,
          rx: 0.45,
          ry: 0.35,
          rz: -0.78,
          scale: 1.02,
          bobAmp: 0.20,
          bobSpeed: 0.55,
          phase: 2.1,
          rotX: 0.10,
          rotY: 0.15,
          rotZ: 0.12,
          parallax: 0.44,
        },
        // Top-left warm coral bead
        {
          geo: beadGeo,
          mat: coralMat,
          nx: -0.82,
          ny: 0.84,
          z: -0.4,
          rx: 0,
          ry: 0,
          rz: 0,
          scale: 1.0,
          bobAmp: 0.16,
          bobSpeed: 0.92,
          phase: 3.3,
          rotX: 0,
          rotY: 0,
          rotZ: 0,
          parallax: 0.74,
        },
        // Mid-right vertical coral capsule
        {
          geo: shortCapsuleGeo,
          mat: coralMat,
          nx: 0.95,
          ny: -0.02,
          z: -2.0,
          rx: 0.30,
          ry: -0.55,
          rz: 0.52,
          scale: 1.06,
          bobAmp: 0.24,
          bobSpeed: 0.52,
          phase: 4.1,
          rotX: 0.12,
          rotY: 0.18,
          rotZ: -0.08,
          parallax: 0.48,
        },
        // Mid-left soft cream bead accent
        {
          geo: smallSphereGeo,
          mat: warmCreamMat,
          nx: -0.96,
          ny: 0.06,
          z: -1.2,
          rx: 0,
          ry: 0,
          rz: 0,
          scale: 0.72,
          bobAmp: 0.15,
          bobSpeed: 0.68,
          phase: 0.8,
          rotX: 0,
          rotY: 0,
          rotZ: 0,
          parallax: 0.58,
        },
        // Lower-left chunky forest torus
        {
          geo: miniTorusGeo,
          mat: forestMat,
          nx: -0.88,
          ny: -0.68,
          z: -1.5,
          rx: -0.55,
          ry: 0.62,
          rz: 0.38,
          scale: 1.05,
          bobAmp: 0.21,
          bobSpeed: 0.58,
          phase: 5.0,
          rotX: -0.11,
          rotY: 0.19,
          rotZ: 0.09,
          parallax: 0.50,
        },
        // Lower-left playful coral sphere
        {
          geo: bigSphereGeo,
          mat: coralMat,
          nx: -0.78,
          ny: -0.86,
          z: -2.6,
          rx: 0,
          ry: 0,
          rz: 0,
          scale: 0.82,
          bobAmp: 0.17,
          bobSpeed: 0.49,
          phase: 2.7,
          rotX: 0,
          rotY: 0,
          rotZ: 0,
          parallax: 0.38,
        },
        // Lower-right deep forest sphere
        {
          geo: bigSphereGeo,
          mat: forestMat,
          nx: 0.90,
          ny: -0.76,
          z: -2.2,
          rx: 0,
          ry: 0,
          rz: 0,
          scale: 0.88,
          bobAmp: 0.19,
          bobSpeed: 0.54,
          phase: 1.9,
          rotX: 0,
          rotY: 0,
          rotZ: 0,
          parallax: 0.42,
        },
        // Lower-right cream rounded capsule accent
        {
          geo: shortCapsuleGeo,
          mat: warmCreamMat,
          nx: 0.78,
          ny: -0.88,
          z: -1.1,
          rx: 0.48,
          ry: 0.18,
          rz: 1.12,
          scale: 0.68,
          bobAmp: 0.14,
          bobSpeed: 0.74,
          phase: 3.9,
          rotX: 0.08,
          rotY: 0.12,
          rotZ: 0.06,
          parallax: 0.60,
        },
      ];

      const items: FloatingItem[] = [];
      for (const s of specs) {
        const mesh = new THREE.Mesh(s.geo, s.mat);
        mesh.scale.setScalar(s.scale);
        mesh.rotation.set(s.rx, s.ry, s.rz);
        worldGroup.add(mesh);
        items.push({
          mesh,
          anchorX: s.nx,
          anchorY: s.ny,
          anchorZ: s.z,
          baseRotX: s.rx,
          baseRotY: s.ry,
          baseRotZ: s.rz,
          bobAmp: s.bobAmp,
          bobSpeed: s.bobSpeed,
          phase: s.phase,
          rotSpeedX: s.rotX,
          rotSpeedY: s.rotY,
          rotSpeedZ: s.rotZ,
          parallaxFactor: s.parallax,
        });
      }

      // Dynamic sizing so 3D accents always frame the edges of the card container
      const halfHeightAtZ = (z: number) => {
        const dist = camera.position.z - z;
        return Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) * dist;
      };

      const layoutAnchors = () => {
        const aspect = camera.aspect;
        const compactScale = aspect < 0.9 ? 0.76 : 1.0;
        for (const item of items) {
          const halfH = halfHeightAtZ(item.anchorZ);
          const halfW = halfH * aspect;
          item.mesh.position.set(
            item.anchorX * halfW * 0.98,
            item.anchorY * halfH * 0.92,
            item.anchorZ
          );
          if (item.mesh.userData.baseScale === undefined) {
            item.mesh.userData.baseScale = item.mesh.scale.x;
          }
          item.mesh.scale.setScalar((item.mesh.userData.baseScale as number) * compactScale);
        }
      };

      const resize = () => {
        if (!renderer || disposed) return;
        const w = Math.max(container.clientWidth, 1);
        const h = Math.max(container.clientHeight, 1);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
        layoutAnchors();
      };

      resize();

      let resizeObserver: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(container);
      }
      window.addEventListener('resize', resize, { passive: true });

      // Smooth pointer parallax state (zero allocations per frame)
      let targetMouseX = 0;
      let targetMouseY = 0;
      let smoothMouseX = 0;
      let smoothMouseY = 0;

      const onPointerMove = (e: PointerEvent) => {
        const w = Math.max(window.innerWidth, 1);
        const h = Math.max(window.innerHeight, 1);
        targetMouseX = (e.clientX / w - 0.5) * 2;
        targetMouseY = (e.clientY / h - 0.5) * 2;
      };
      const onPointerLeave = () => {
        targetMouseX = 0;
        targetMouseY = 0;
      };

      window.addEventListener('pointermove', onPointerMove, { passive: true });
      document.addEventListener('pointerleave', onPointerLeave, { passive: true });

      const prefersReducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      let prevNow = performance.now();
      let elapsed = 0;

      const renderFrame = (dt: number) => {
        elapsed += dt;
        smoothMouseX = THREE.MathUtils.damp(smoothMouseX, targetMouseX, 3.2, dt);
        smoothMouseY = THREE.MathUtils.damp(smoothMouseY, targetMouseY, 3.2, dt);

        // Subtle global parallax tilt
        worldGroup.rotation.y = smoothMouseX * 0.065;
        worldGroup.rotation.x = smoothMouseY * 0.045;

        const aspect = camera.aspect;
        for (const item of items) {
          const halfH = halfHeightAtZ(item.anchorZ);
          const halfW = halfH * aspect;
          const bobY = Math.sin(elapsed * item.bobSpeed + item.phase) * item.bobAmp;
          const driftX = Math.cos(elapsed * item.bobSpeed * 0.65 + item.phase) * (item.bobAmp * 0.42);
          item.mesh.position.x = item.anchorX * halfW * 0.98 + driftX - smoothMouseX * item.parallaxFactor * 0.36;
          item.mesh.position.y = item.anchorY * halfH * 0.92 + bobY + smoothMouseY * item.parallaxFactor * 0.28;
          item.mesh.rotation.x = item.baseRotX + Math.sin(elapsed * 0.42 + item.phase) * 0.14 + item.rotSpeedX * elapsed * 0.35;
          item.mesh.rotation.y = item.baseRotY + Math.cos(elapsed * 0.36 + item.phase) * 0.18 + item.rotSpeedY * elapsed * 0.35;
          item.mesh.rotation.z = item.baseRotZ + Math.sin(elapsed * 0.28 + item.phase) * 0.10 + item.rotSpeedZ * elapsed * 0.3;
        }

        renderer?.render(scene, camera);
      };

      // Initial crisp frame
      renderFrame(0.016);

      const scheduleNext = () => {
        if (disposed || prefersReducedMotion) return;
        if (isSoftwareGl) {
          timeoutId = window.setTimeout(() => {
            if (!disposed) rafId = window.requestAnimationFrame(tick);
          }, 220);
        } else {
          rafId = window.requestAnimationFrame(tick);
        }
      };

      const tick = (now: number) => {
        if (disposed) return;
        const dt = Math.min(Math.max((now - prevNow) / 1000, 0.001), 0.1);
        prevNow = now;
        if (document.visibilityState === 'visible') {
          renderFrame(dt);
        }
        scheduleNext();
      };

      scheduleNext();

      return () => {
        disposed = true;
        if (rafId) window.cancelAnimationFrame(rafId);
        if (timeoutId !== null) window.clearTimeout(timeoutId);
        if (resizeObserver) resizeObserver.disconnect();
        window.removeEventListener('resize', resize);
        window.removeEventListener('pointermove', onPointerMove);
        document.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('webglcontextlost', handleContextLost);

        for (const g of geometries) g.dispose();
        for (const m of materials) m.dispose();
        if (envRT) envRT.dispose();
        if (roomEnv) roomEnv.dispose();
        if (pmrem) pmrem.dispose();
        if (renderer) {
          renderer.dispose();
          if (renderer.domElement.parentNode === container) {
            container.removeChild(renderer.domElement);
          }
        }
      };
    } catch {
      if (renderer) {
        try {
          renderer.dispose();
        } catch {
          // ignore
        }
      }
      onContextFailed();
    }
  }, [onContextFailed]);

  return <div ref={containerRef} className="ds-3d-layer" aria-hidden="true" />;
}

/**
 * Standalone ambient 3D decorative layer behind DoneSprint feature cards.
 * Uses a single shared vanilla Three.js WebGL canvas with pointer-events disabled
 * and zero dependency on application state or business logic.
 */
export function FeatureCards3DLayer() {
  const [fallbackActive, setFallbackActive] = useState<boolean>(() => !isWebGLAvailable());

  if (fallbackActive) {
    return <GradientFallback />;
  }

  return (
    <SceneErrorBoundary fallback={<GradientFallback />}>
      <FeatureCards3DCanvas onContextFailed={() => setFallbackActive(true)} />
    </SceneErrorBoundary>
  );
}
