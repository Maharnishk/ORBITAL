'use client';
import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { Suspense, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Severity, ThreatEvent, ThreatSource } from '@/lib/types';
import { SEVERITIES, SEVERITY_COLORS } from '@/lib/types';
import { hasValidEndpoints, latLonToVec3, plottableGeo } from '@/lib/utils';
import { buildVectorBorders, createEarthTextures } from '@/lib/worldMap';

const R = 1;
const CAMERA_HOME: [number, number, number] = [0.25, 0.72, 2.85];
const SEVERITY_RANK: Record<Severity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const fn = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener?.('change', fn);
    return () => mq.removeEventListener?.('change', fn);
  }, []);
  return reduced;
}

/** Equirectangular textured Earth with matte land / subtly glossy ocean. */
function EarthSphere() {
  const textures = useMemo(() => createEarthTextures(2048, 1024), []);
  useEffect(() => () => textures.dispose(), [textures]);
  return (
    <mesh>
      <sphereGeometry args={[R, 72, 72]} />
      <meshStandardMaterial
        map={textures.map}
        roughnessMap={textures.roughnessMap}
        roughness={0.96}
        metalness={0.02}
        emissive="#ffffff"
        emissiveMap={textures.map}
        emissiveIntensity={0.42}
      />
    </mesh>
  );
}

/** Vector coastlines and interior country borders for crisp zoom clarity. */
function VectorGeography() {
  const { coastGeom, borderGeom } = useMemo(() => {
    const { coastlines, borders } = buildVectorBorders(R * 1.0018);
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.BufferAttribute(coastlines, 3));
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(borders, 3));
    return { coastGeom: cg, borderGeom: bg };
  }, []);
  useEffect(
    () => () => {
      coastGeom.dispose();
      borderGeom.dispose();
    },
    [coastGeom, borderGeom]
  );
  return (
    <group>
      <lineSegments geometry={borderGeom}>
        <lineBasicMaterial color="#33506E" transparent opacity={0.5} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={coastGeom}>
        <lineBasicMaterial color="#7DD3FC" transparent opacity={0.85} depthWrite={false} />
      </lineSegments>
    </group>
  );
}

/** Subtle lat/lon tactical graticule lines. */
function Graticule() {
  const geom = useMemo(() => {
    const pts: number[] = [];
    const seg = (a: [number, number, number], b: [number, number, number]) => pts.push(...a, ...b);
    for (let lat = -60; lat <= 60; lat += 30) {
      let prev: [number, number, number] | null = null;
      for (let lon = -180; lon <= 180; lon += 6) {
        const p = latLonToVec3(lat, lon, R * 1.0008);
        if (prev) seg(prev, p);
        prev = p;
      }
    }
    for (let lon = -180; lon < 180; lon += 30) {
      let prev: [number, number, number] | null = null;
      for (let lat = -90; lat <= 90; lat += 6) {
        const p = latLonToVec3(lat, lon, R * 1.0008);
        if (prev) seg(prev, p);
        prev = p;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    return g;
  }, []);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <lineSegments geometry={geom}>
      <lineBasicMaterial color="#1B2A3D" transparent opacity={0.32} depthWrite={false} />
    </lineSegments>
  );
}

/** Custom GLSL Fresnel atmosphere halo + subtle inner horizon sheen. */
function Atmosphere() {
  const outerMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: `
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vNormal = normalize(normalMatrix * normal);
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mvPosition.xyz;
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: `
          varying vec3 vNormal;
          varying vec3 vViewPos;
          uniform vec3 glowColor;
          void main() {
            vec3 viewDir = normalize(vViewPos);
            float intensity = pow(clamp(0.56 - dot(vNormal, viewDir), 0.0, 1.0), 4.2);
            gl_FragColor = vec4(glowColor, intensity * 0.18);
          }
        `,
        uniforms: {
          glowColor: { value: new THREE.Color('#38BDF8') },
        },
        blending: THREE.AdditiveBlending,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
      }),
    []
  );

  const innerMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: `
          varying vec3 vNormal;
          varying vec3 vViewPos;
          void main() {
            vNormal = normalize(normalMatrix * normal);
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            vViewPos = -mvPosition.xyz;
            gl_Position = projectionMatrix * mvPosition;
          }
        `,
        fragmentShader: `
          varying vec3 vNormal;
          varying vec3 vViewPos;
          uniform vec3 rimColor;
          void main() {
            vec3 viewDir = normalize(vViewPos);
            float rim = pow(clamp(1.0 - max(dot(vNormal, viewDir), 0.0), 0.0, 1.0), 3.8);
            gl_FragColor = vec4(rimColor, rim * 0.10);
          }
        `,
        uniforms: {
          rimColor: { value: new THREE.Color('#38BDF8') },
        },
        blending: THREE.AdditiveBlending,
        side: THREE.FrontSide,
        transparent: true,
        depthWrite: false,
      }),
    []
  );

  useEffect(
    () => () => {
      outerMat.dispose();
      innerMat.dispose();
    },
    [outerMat, innerMat]
  );

  return (
    <group>
      <mesh scale={1.11} material={outerMat}>
        <sphereGeometry args={[R, 48, 48]} />
      </mesh>
      <mesh scale={1.003} material={innerMat}>
        <sphereGeometry args={[R, 48, 48]} />
      </mesh>
    </group>
  );
}

/** Restrained distant starfield for spatial context. */
function Starfield({ count = 420 }: { count?: number }) {
  const geom = useMemo(() => {
    const pts = new Float32Array(count * 3);
    // Deterministic pseudo-random distribution so SSR/CSR never diverges
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < count; i++) {
      const u = rand();
      const v = rand();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const rad = 7 + rand() * 5;
      pts[i * 3] = rad * Math.sin(phi) * Math.cos(theta);
      pts[i * 3 + 1] = rad * Math.cos(phi);
      pts[i * 3 + 2] = rad * Math.sin(phi) * Math.sin(theta);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    return g;
  }, [count]);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <points geometry={geom}>
      <pointsMaterial color="#5B7A94" size={0.032} sizeAttenuation transparent opacity={0.35} depthWrite={false} />
    </points>
  );
}

/** Both reported endpoints must be valid and distinct enough to draw a curve. */
function arcEndpoints(e: ThreatEvent): {
  from: [number, number, number];
  to: [number, number, number];
} | null {
  if (!hasValidEndpoints(e)) return null;
  const from = latLonToVec3(e.srcGeo!.lat, e.srcGeo!.lon, R * 1.006);
  const to = latLonToVec3(e.dstGeo!.lat, e.dstGeo!.lon, R * 1.006);
  const dist = Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]);
  if (dist < 0.02) return null;
  return { from, to };
}

const ARC_SEGMENTS = 56;
const TRAIL_POINTS = 10;

const ThreatArc = memo(function ThreatArc({
  from,
  to,
  color,
  animated,
  highlighted,
  dimmed,
  phase,
}: {
  from: [number, number, number];
  to: [number, number, number];
  color: string;
  animated: boolean;
  highlighted: boolean;
  dimmed: boolean;
  phase: number;
}) {
  const curve = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const dist = a.distanceTo(b);
    const lift = Math.min(0.58, 0.1 + dist * 0.28);
    const mid = a.clone().add(b).multiplyScalar(0.5).normalize().multiplyScalar(R * (1 + lift));
    return new THREE.QuadraticBezierCurve3(a, mid, b);
  }, [from, to]);

  const baseLine = useMemo(() => {
    const points = curve.getPoints(ARC_SEGMENTS);
    const positions = new Float32Array(points.length * 3);
    const colors = new Float32Array(points.length * 3);
    const c = new THREE.Color(color);
    const srcColor = c.clone().multiplyScalar(0.35);
    const dstColor = c.clone().lerp(new THREE.Color('#ffffff'), 0.25);

    points.forEach((p, i) => {
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
      const t = i / (points.length - 1);
      const mixed = srcColor.clone().lerp(dstColor, t);
      colors[i * 3] = mixed.r;
      colors[i * 3 + 1] = mixed.g;
      colors[i * 3 + 2] = mixed.b;
    });

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    return new THREE.Line(g, mat);
  }, [curve, color]);

  // Smooth trailing comet pulse traveling along the arc from src -> dst.
  const trailLine = useMemo(() => {
    const positions = new Float32Array(TRAIL_POINTS * 3);
    const colors = new Float32Array(TRAIL_POINTS * 3);
    const c = new THREE.Color(color);
    const bright = c.clone().lerp(new THREE.Color('#ffffff'), 0.55);
    for (let i = 0; i < TRAIL_POINTS; i++) {
      const fade = i / (TRAIL_POINTS - 1);
      const mixed = c.clone().lerp(bright, fade).multiplyScalar(fade * fade);
      colors[i * 3] = mixed.r;
      colors[i * 3 + 1] = mixed.g;
      colors[i * 3 + 2] = mixed.b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    return new THREE.Line(g, mat);
  }, [color]);

  useEffect(() => {
    const mat = baseLine.material as THREE.LineBasicMaterial;
    mat.opacity = highlighted ? 0.95 : dimmed ? 0.1 : 0.48;
  }, [baseLine, highlighted, dimmed]);

  useEffect(() => {
    const mat = trailLine.material as THREE.LineBasicMaterial;
    mat.opacity = highlighted ? 1.0 : dimmed ? 0.08 : 0.82;
  }, [trailLine, highlighted, dimmed]);

  useEffect(
    () => () => {
      baseLine.geometry.dispose();
      (baseLine.material as THREE.Material).dispose();
      trailLine.geometry.dispose();
      (trailLine.material as THREE.Material).dispose();
    },
    [baseLine, trailLine]
  );

  const headRef = useRef<THREE.Mesh>(null);
  const tmpPt = useMemo(() => new THREE.Vector3(), []);

  useFrame(({ clock }) => {
    if (!animated) return;
    const speed = highlighted ? 0.38 : 0.24;
    const headT = (clock.elapsedTime * speed + phase) % 1;
    const attr = trailLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    const trailLen = highlighted ? 0.24 : 0.16;

    for (let i = 0; i < TRAIL_POINTS; i++) {
      const frac = i / (TRAIL_POINTS - 1);
      const t = Math.max(0, headT - (1 - frac) * trailLen);
      curve.getPoint(t, tmpPt);
      arr[i * 3] = tmpPt.x;
      arr[i * 3 + 1] = tmpPt.y;
      arr[i * 3 + 2] = tmpPt.z;
    }
    attr.needsUpdate = true;

    if (headRef.current) {
      curve.getPoint(headT, tmpPt);
      headRef.current.position.copy(tmpPt);
    }
  });

  const endMarkerPos = useMemo(() => new THREE.Vector3(...to), [to]);
  const startMarkerPos = useMemo(() => new THREE.Vector3(...from), [from]);

  return (
    <group>
      <primitive object={baseLine} />
      {animated && <primitive object={trailLine} />}
      {animated && !dimmed && (
        <mesh ref={headRef}>
          <sphereGeometry args={[highlighted ? 0.014 : 0.009, 10, 10]} />
          <meshBasicMaterial color={highlighted ? '#ffffff' : color} transparent opacity={highlighted ? 1 : 0.9} />
        </mesh>
      )}
      {highlighted && (
        <>
          <mesh position={startMarkerPos}>
            <sphereGeometry args={[0.015, 12, 12]} />
            <meshBasicMaterial color="#E8EEF6" />
          </mesh>
          <mesh position={endMarkerPos}>
            <sphereGeometry args={[0.018, 12, 12]} />
            <meshBasicMaterial color={color} />
          </mesh>
        </>
      )}
    </group>
  );
});

interface MarkerHover {
  id: string;
  count: number;
  x: number;
  y: number;
}

interface SiteCluster {
  key: string;
  pos: [number, number, number];
  events: ThreatEvent[];
  primaryEvent: ThreatEvent;
  severity: Severity;
  containsSelected: boolean;
  containsHovered: boolean;
}

/** Surface-aligned expanding pulse ring for active/critical/selected nodes. */
function PulseRing({
  pos,
  color,
  baseRadius,
  speed,
  phase,
  selected,
}: {
  pos: [number, number, number];
  color: string;
  baseRadius: number;
  speed: number;
  phase: number;
  selected: boolean;
}) {
  const ringRef = useRef<THREE.Mesh>(null);
  const matRef = useRef<THREE.MeshBasicMaterial>(null);

  const quat = useMemo(() => {
    const normal = new THREE.Vector3(...pos).normalize();
    return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  }, [pos]);

  useFrame(({ clock }) => {
    if (!ringRef.current || !matRef.current) return;
    const p = (clock.elapsedTime * speed + phase) % 1;
    const scale = 1 + p * (selected ? 2.8 : 2.1);
    ringRef.current.scale.set(scale, scale, 1);
    matRef.current.opacity = (1 - p) * (selected ? 0.85 : 0.55);
  });

  return (
    <mesh ref={ringRef} quaternion={quat}>
      <ringGeometry args={[baseRadius * 0.88, baseRadius * 1.15, 28]} />
      <meshBasicMaterial
        ref={matRef}
        color={color}
        side={THREE.DoubleSide}
        transparent
        opacity={0.5}
        blending={THREE.AdditiveBlending}
        depthWrite={false}
      />
    </mesh>
  );
}

/** Static surface-aligned selection reticle ring. */
function SelectionReticle({ pos }: { pos: [number, number, number] }) {
  const quat = useMemo(() => {
    const normal = new THREE.Vector3(...pos).normalize();
    return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  }, [pos]);
  return (
    <mesh quaternion={quat}>
      <ringGeometry args={[0.032, 0.04, 32]} />
      <meshBasicMaterial color="#38BDF8" side={THREE.DoubleSide} transparent opacity={0.95} depthWrite={false} />
    </mesh>
  );
}

const Markers = memo(function Markers({
  clusters,
  onSelect,
  onHover,
  onLeave,
  reduced,
  hasActiveFocus,
}: {
  clusters: SiteCluster[];
  onSelect: (id: string) => void;
  onHover: (h: MarkerHover, ev: ThreeEvent<PointerEvent>) => void;
  onLeave: () => void;
  reduced: boolean;
  hasActiveFocus: boolean;
}) {
  return (
    <group>
      {clusters.map((cluster, idx) => {
        const { key, pos, primaryEvent, severity, events, containsSelected, containsHovered } = cluster;
        const color = containsSelected ? '#38BDF8' : SEVERITY_COLORS[severity];
        const sizeBoost = Math.min(0.014, (events.length - 1) * 0.0022);
        const radius = (containsSelected ? 0.021 : 0.013) + sizeBoost;
        const isHigh = severity === 'critical' || severity === 'high';
        const shouldPulse = !reduced && (containsSelected || containsHovered || isHigh);
        const dimmed = hasActiveFocus && !containsSelected && !containsHovered;

        return (
          <group key={key} position={pos}>
            <mesh
              onClick={(ev) => {
                ev.stopPropagation();
                onSelect(primaryEvent.id);
              }}
              onPointerOver={(ev) => {
                ev.stopPropagation();
                document.body.style.cursor = 'pointer';
                onHover(
                  {
                    id: primaryEvent.id,
                    count: events.length,
                    x: ev.nativeEvent.clientX,
                    y: ev.nativeEvent.clientY,
                  },
                  ev
                );
              }}
              onPointerMove={(ev) => {
                onHover(
                  {
                    id: primaryEvent.id,
                    count: events.length,
                    x: ev.nativeEvent.clientX,
                    y: ev.nativeEvent.clientY,
                  },
                  ev
                );
              }}
              onPointerOut={() => {
                document.body.style.cursor = 'auto';
                onLeave();
              }}
            >
              <sphereGeometry args={[radius, 16, 16]} />
              <meshBasicMaterial
                color={SEVERITY_COLORS[severity]}
                transparent
                opacity={dimmed ? 0.35 : 0.96}
              />
            </mesh>
            {/* Outer subtle halo dot */}
            <mesh>
              <sphereGeometry args={[radius * 1.55, 12, 12]} />
              <meshBasicMaterial
                color={color}
                transparent
                opacity={dimmed ? 0.04 : containsSelected ? 0.25 : 0.14}
                blending={THREE.AdditiveBlending}
                depthWrite={false}
              />
            </mesh>
            {containsSelected && <SelectionReticle pos={pos} />}
            {shouldPulse && (
              <PulseRing
                pos={pos}
                color={color}
                baseRadius={Math.max(0.022, radius * 1.45)}
                speed={containsSelected ? 0.55 : severity === 'critical' ? 0.6 : 0.38}
                phase={(idx * 0.27) % 1}
                selected={containsSelected}
              />
            )}
          </group>
        );
      })}
    </group>
  );
});

/** Smoothly rotates the camera to frame the selected marker without fighting user drags. */
function CameraRig({
  targetPos,
  controlsRef,
  reduced,
  focusVersion,
}: {
  targetPos: [number, number, number] | null;
  controlsRef: React.RefObject<any>;
  reduced: boolean;
  focusVersion: number;
}) {
  const { camera } = useThree();
  const desiredDir = useRef<THREE.Vector3 | null>(null);
  const desiredDist = useRef<number>(2.75);
  const lastVersion = useRef(0);

  useEffect(() => {
    if (!targetPos || focusVersion === lastVersion.current) return;
    lastVersion.current = focusVersion;
    const dir = new THREE.Vector3(...targetPos).normalize();
    const curDist = camera.position.length();
    const nextDist = Math.min(3.1, Math.max(2.15, curDist));

    if (reduced) {
      camera.position.copy(dir.multiplyScalar(nextDist));
      controlsRef.current?.update?.();
      desiredDir.current = null;
      return;
    }

    desiredDir.current = dir;
    desiredDist.current = nextDist;
  }, [targetPos, focusVersion, reduced, camera, controlsRef]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls?.addEventListener) return;
    const cancelFly = () => {
      desiredDir.current = null;
    };
    controls.addEventListener('start', cancelFly);
    return () => {
      controls.removeEventListener('start', cancelFly);
    };
  }, [controlsRef]);

  useFrame((_, delta) => {
    if (!desiredDir.current) return;
    const curDist = camera.position.length();
    const curDir = camera.position.clone().normalize();
    const alpha = 1 - Math.exp(-delta * 4.5);

    const nextDir = curDir.lerp(desiredDir.current, alpha).normalize();
    const nextDist = THREE.MathUtils.lerp(curDist, desiredDist.current, alpha);
    camera.position.copy(nextDir.multiplyScalar(nextDist));
    controlsRef.current?.update?.();

    if (nextDir.angleTo(desiredDir.current) < 0.015 && Math.abs(nextDist - desiredDist.current) < 0.02) {
      desiredDir.current = null;
    }
  });

  return null;
}

function Scene({
  events,
  selectedId,
  hoveredId,
  onSelect,
  onHover,
  onLeave,
  showArcs,
  autoRotate,
  reduced,
  controlsRef,
  focusVersion,
}: {
  events: ThreatEvent[];
  selectedId: string | null;
  hoveredId: string | null;
  onSelect: (id: string) => void;
  onHover: (h: MarkerHover, ev: ThreeEvent<PointerEvent>) => void;
  onLeave: () => void;
  showArcs: boolean;
  autoRotate: boolean;
  reduced: boolean;
  controlsRef: React.RefObject<any>;
  focusVersion: number;
}) {
  const activeId = hoveredId ?? selectedId;

  const clusters = useMemo<SiteCluster[]>(() => {
    const map = new Map<string, ThreatEvent[]>();
    for (const e of events) {
      const g = plottableGeo(e);
      if (!g) continue;
      const key = `${g.lat.toFixed(2)},${g.lon.toFixed(2)}`;
      const bucket = map.get(key);
      if (bucket) bucket.push(e);
      else map.set(key, [e]);
    }

    const result: SiteCluster[] = [];
    for (const [key, list] of map.entries()) {
      const sample = plottableGeo(list[0])!;
      let topSev: Severity = list[0].severity;
      let primary = list[0];
      let containsSelected = false;
      let containsHovered = false;
      for (const e of list) {
        if (SEVERITY_RANK[e.severity] > SEVERITY_RANK[topSev]) {
          topSev = e.severity;
          primary = e;
        }
        if (e.id === selectedId) {
          containsSelected = true;
          primary = e;
        }
        if (e.id === hoveredId) {
          containsHovered = true;
        }
      }
      result.push({
        key,
        pos: latLonToVec3(sample.lat, sample.lon, R * 1.012),
        events: list,
        primaryEvent: primary,
        severity: topSev,
        containsSelected,
        containsHovered,
      });
    }
    return result;
  }, [events, selectedId, hoveredId]);

  const arcs = useMemo(() => {
    if (!showArcs) return [];
    const mapped = events.flatMap((e) => {
      const g = arcEndpoints(e);
      return g ? [{ e, ...g }] : [];
    });
    // Ensure the active event's arc is always included even past the 36-arc cap.
    const limited = mapped.slice(0, 36);
    if (activeId && !limited.some((a) => a.e.id === activeId)) {
      const activeArc = mapped.find((a) => a.e.id === activeId);
      if (activeArc) limited.push(activeArc);
    }
    return limited;
  }, [events, showArcs, activeId]);

  const selectedPos = useMemo<[number, number, number] | null>(() => {
    if (!selectedId) return null;
    const ev = events.find((e) => e.id === selectedId);
    if (!ev) return null;
    const g = plottableGeo(ev);
    return g ? latLonToVec3(g.lat, g.lon, R * 1.012) : null;
  }, [events, selectedId]);

  const hasActiveArc = !!activeId && arcs.some((a) => a.e.id === activeId);

  return (
    <>
      <ambientLight intensity={1.05} />
      <directionalLight position={[4, 2.5, 4]} intensity={1.1} color="#E8EEF6" />
      <directionalLight position={[-4, -2, -3]} intensity={0.35} color="#256B8A" />
      <Starfield />
      <EarthSphere />
      <Graticule />
      <VectorGeography />
      <Atmosphere />
      {arcs.map(({ e, from, to }, idx) => {
        const isHighlighted = e.id === activeId;
        const isDimmed = hasActiveArc && !isHighlighted;
        return (
          <ThreatArc
            key={`arc-${e.id}`}
            from={from}
            to={to}
            color={SEVERITY_COLORS[e.severity]}
            animated={!reduced}
            highlighted={isHighlighted}
            dimmed={isDimmed}
            phase={(idx * 0.19) % 1}
          />
        );
      })}
      <Markers
        clusters={clusters}
        onSelect={onSelect}
        onHover={onHover}
        onLeave={onLeave}
        reduced={reduced}
        hasActiveFocus={!!hoveredId}
      />
      <CameraRig
        targetPos={selectedPos}
        controlsRef={controlsRef}
        reduced={reduced}
        focusVersion={focusVersion}
      />
      <OrbitControls
        ref={controlsRef}
        enablePan={false}
        enableDamping
        dampingFactor={0.07}
        minDistance={1.55}
        maxDistance={5.5}
        autoRotate={autoRotate && !reduced && !hoveredId}
        autoRotateSpeed={0.45}
        makeDefault
      />
    </>
  );
}

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

export default function GlobePanel({
  events,
  sources,
  selectedId,
  onSelect,
}: {
  events: ThreatEvent[];
  sources: ThreatSource[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const reduced = usePrefersReducedMotion();
  const [showArcs, setShowArcs] = useState(true);
  const [autoRotate, setAutoRotate] = useState(true);
  const [mounted, setMounted] = useState(false);
  const [noWebgl, setNoWebgl] = useState(false);
  const [hovered, setHovered] = useState<{ id: string; count: number } | null>(null);
  const [focusVersion, setFocusVersion] = useState(0);
  const controlsRef = useRef<any>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const lastPos = useRef({ x: 0, y: 0 });
  const prevSelectedRef = useRef<string | null>(null);

  const sourceNames = useMemo(
    () => new Map(sources.map((s) => [s.id, s.name])),
    [sources]
  );

  useEffect(() => {
    setMounted(true);
    setNoWebgl(!webglAvailable());
  }, []);

  // Trigger camera fly-to whenever the selected event changes.
  useEffect(() => {
    if (selectedId && selectedId !== prevSelectedRef.current) {
      setFocusVersion((v) => v + 1);
    }
    prevSelectedRef.current = selectedId;
  }, [selectedId]);

  const placeTooltip = useCallback((clientX: number, clientY: number) => {
    const box = containerRef.current?.getBoundingClientRect();
    const tip = tooltipRef.current;
    if (!box || !tip) return;
    const x = clientX - box.left;
    const y = clientY - box.top;
    const flipX = x > box.width - 240;
    const flipY = y < 110;
    tip.style.transform = `translate(${flipX ? x - 216 : x + 14}px, ${flipY ? y + 16 : y - 96}px)`;
  }, []);

  const handleHover = useCallback(
    (h: MarkerHover) => {
      lastPos.current = { x: h.x, y: h.y };
      setHovered((prev) =>
        prev && prev.id === h.id && prev.count === h.count ? prev : { id: h.id, count: h.count }
      );
      placeTooltip(h.x, h.y);
    },
    [placeTooltip]
  );

  useEffect(() => {
    if (hovered) placeTooltip(lastPos.current.x, lastPos.current.y);
  }, [hovered, placeTooltip]);

  const handleLeave = useCallback(() => setHovered(null), []);

  const resetCamera = useCallback(() => {
    controlsRef.current?.reset?.();
  }, []);

  const hoveredEvent = hovered ? events.find((e) => e.id === hovered.id) ?? null : null;
  const selectedEvent = selectedId ? events.find((e) => e.id === selectedId) ?? null : null;
  const selectedHasGeo = selectedEvent ? !!plottableGeo(selectedEvent) : false;

  const geoCount = useMemo(() => events.filter((e) => plottableGeo(e)).length, [events]);
  const siteCount = useMemo(() => {
    const keys = new Set<string>();
    for (const e of events) {
      const g = plottableGeo(e);
      if (g) keys.add(`${g.lat.toFixed(2)},${g.lon.toFixed(2)}`);
    }
    return keys.size;
  }, [events]);
  const arcCount = useMemo(() => events.filter((e) => arcEndpoints(e)).length, [events]);

  const originLabel = useMemo(() => {
    const origins = new Set(events.map((e) => e.dataOrigin));
    if (origins.size === 0) return 'NO DATA';
    if (origins.size > 1) return 'MIXED ORIGINS';
    if (origins.has('simulation')) return 'SIMULATED';
    if (origins.has('public-intel')) return 'PUBLIC INTEL';
    return 'OBSERVED TELEMETRY';
  }, [events]);

  return (
    <section aria-label="Threat globe" className="rounded-lg border border-border bg-panel overflow-hidden">
      <div className="px-4 py-2.5 flex items-center gap-2 flex-wrap border-b border-border/60">
        <h2
          className="text-[11px] font-mono tracking-[0.18em] text-secondary"
          title="Origin label reflects the data_origin values of the events currently in view."
        >
          THREAT GLOBE · <span className="text-primary/90">{originLabel}</span>
        </h2>
        {mounted && !noWebgl && (
          <div className="ml-auto flex items-center gap-1.5">
            <button
              onClick={() => setShowArcs((v) => !v)}
              aria-pressed={showArcs}
              title="Arcs are drawn only for events with two valid reported locations. They do not imply attack traffic."
              className={`focus-ring rounded border px-2 py-1 text-[11px] font-mono ${
                showArcs ? 'border-phosphor/50 text-phosphor bg-phosphor/10' : 'border-border text-secondary hover:text-primary'
              }`}
            >
              Arcs {showArcs ? 'on' : 'off'}
            </button>
            <button
              onClick={() => setAutoRotate((v) => !v)}
              aria-pressed={autoRotate && !reduced}
              disabled={reduced}
              title={
                reduced
                  ? 'Auto-rotation is off because your system requests reduced motion.'
                  : 'Toggle globe auto-rotation'
              }
              className={`focus-ring rounded border px-2 py-1 text-[11px] font-mono disabled:cursor-not-allowed disabled:opacity-50 ${
                autoRotate && !reduced
                  ? 'border-phosphor/50 text-phosphor bg-phosphor/10'
                  : 'border-border text-secondary hover:text-primary'
              }`}
            >
              Rotate {reduced ? 'paused' : autoRotate ? 'on' : 'off'}
            </button>
            <button
              onClick={resetCamera}
              title="Reset the camera to the default position"
              className="focus-ring rounded border border-border px-2 py-1 text-[11px] font-mono text-secondary hover:text-primary"
            >
              Reset view
            </button>
          </div>
        )}
      </div>

      <div ref={containerRef} className="relative h-[420px] lg:h-[520px] bg-[#05070D]">
        {!mounted || noWebgl ? (
          <div className="absolute inset-0 grid place-items-center p-8 text-center">
            <div>
              <p className="text-[14px] font-semibold">
                {noWebgl ? 'WebGL is unavailable' : 'Loading globe…'}
              </p>
              <p className="mt-1 text-[12.5px] text-secondary max-w-md">
                {noWebgl
                  ? 'Your browser or device blocked WebGL, so the 3D view cannot render. The event stream, inspector, filters, and timeline below remain fully usable.'
                  : 'Preparing the interactive view.'}
              </p>
              {noWebgl && (
                <ul className="mt-3 text-[12px] font-mono text-secondary space-y-1">
                  {events.slice(0, 6).map((e) => (
                    <li key={e.id}>
                      {e.indicator} · {e.severity} · {plottableGeo(e)?.label ?? 'no reported geo'}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div
            role="img"
            aria-label={`Interactive 3D threat globe with world continents and country borders plotting ${geoCount} events across ${siteCount} coordinates. Use the event stream for keyboard selection.`}
            aria-describedby="globe-hint"
            className="absolute inset-0"
          >
            <Suspense
              fallback={
                <div className="absolute inset-0 grid place-items-center text-[12px] font-mono text-secondary">
                  Loading globe…
                </div>
              }
            >
              <Canvas
                camera={{ position: CAMERA_HOME, fov: 40 }}
                dpr={[1, 2]}
                gl={{ antialias: true, alpha: false, powerPreference: 'high-performance' }}
                onCreated={({ gl }) => gl.setClearColor('#05070D')}
              >
                <Scene
                  events={events}
                  selectedId={selectedId}
                  hoveredId={hovered?.id ?? null}
                  onSelect={onSelect}
                  onHover={handleHover}
                  onLeave={handleLeave}
                  showArcs={showArcs}
                  autoRotate={autoRotate}
                  reduced={reduced}
                  controlsRef={controlsRef}
                  focusVersion={focusVersion}
                />
              </Canvas>
            </Suspense>
          </div>
        )}

        {/* Hover tooltip */}
        {hoveredEvent && (
          <div
            ref={tooltipRef}
            className="pointer-events-none absolute left-0 top-0 w-56 rounded-md border border-strong/70 bg-panel/95 px-2.5 py-2 shadow-xl backdrop-blur-sm"
            style={{ transform: 'translate(-9999px, -9999px)' }}
          >
            <div className="flex items-center gap-1.5">
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: SEVERITY_COLORS[hoveredEvent.severity] }}
                aria-hidden
              />
              <span
                className="text-[10px] font-mono uppercase tracking-[0.12em]"
                style={{ color: SEVERITY_COLORS[hoveredEvent.severity] }}
              >
                {hoveredEvent.severity}
              </span>
              {hovered && hovered.count > 1 && (
                <span className="rounded bg-elevated px-1 py-px text-[9.5px] font-mono text-primary/90">
                  +{hovered.count - 1} more
                </span>
              )}
              <span className="ml-auto text-[10px] font-mono text-secondary">{hoveredEvent.id}</span>
            </div>
            <div className="mt-1 font-mono text-[12px] text-phosphor truncate">
              {hoveredEvent.indicator}
            </div>
            <div className="mt-0.5 text-[11px] text-secondary truncate">
              {sourceNames.get(hoveredEvent.sourceId) ?? hoveredEvent.sourceId} · {hoveredEvent.type}
            </div>
          </div>
        )}

        {/* Top-left subtle telemetry chip */}
        {mounted && !noWebgl && events.length > 0 && (
          <div className="pointer-events-none absolute left-3 top-3 rounded border border-border/80 bg-panel/80 px-2 py-1 text-[10px] font-mono text-secondary backdrop-blur-sm tabular-nums">
            <span className="text-primary">{geoCount}</span> events ·{' '}
            <span className="text-primary">{siteCount}</span> sites ·{' '}
            <span className="text-primary">{showArcs ? Math.min(36, arcCount) : 0}</span> arcs
          </div>
        )}

        {/* Top-right selected chip */}
        {selectedEvent && (
          <div className="absolute right-3 top-3 max-w-[calc(100%-9rem)] truncate rounded border border-phosphor/40 bg-panel/90 px-2.5 py-1 text-[11px] font-mono backdrop-blur-sm">
            <span className="text-secondary">SELECTED </span>
            <span className="text-phosphor">{selectedEvent.indicator}</span>
            {!selectedHasGeo && (
              <span className="ml-1.5 text-[10px] text-amber">· no coords</span>
            )}
          </div>
        )}

        {events.length === 0 && mounted && !noWebgl && (
          <div className="pointer-events-none absolute inset-x-4 top-1/2 -translate-y-1/2 mx-auto w-fit max-w-md rounded border border-border bg-panel/95 px-4 py-3 text-center text-[12px] text-secondary backdrop-blur-sm">
            No events match the current filters, so there is nothing to plot. Adjust the filters or time range.
          </div>
        )}
        {events.length > 0 && geoCount === 0 && (
          <div className="absolute inset-x-0 top-12 mx-auto w-fit rounded border border-border bg-panel/95 px-3 py-1.5 text-[11.5px] text-secondary">
            No geography in view — selected events have no valid reported coordinates.
          </div>
        )}
      </div>

      {/* Compact legend bar below the canvas (no sphere overlap) */}
      <div
        id="globe-hint"
        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border/60 bg-panel px-4 py-2 text-[10.5px] font-mono text-secondary"
      >
        <div className="flex flex-wrap items-center gap-3" aria-label="Severity legend">
          {SEVERITIES.map((s) => (
            <span key={s} className="inline-flex items-center gap-1.5">
              <span
                className="w-2 h-2 rounded-full"
                style={{ background: SEVERITY_COLORS[s] }}
                aria-hidden
              />
              {s}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px]">
          <span title="Arcs require two valid reported endpoints; they do not imply attack traffic.">
            Reported endpoints only
          </span>
          {reduced ? (
            <span className="text-amber">Reduced motion: animations off</span>
          ) : (
            <span className="hidden sm:inline">Drag to orbit · Scroll to zoom · Click node to inspect</span>
          )}
        </div>
      </div>

      <span aria-live="polite" className="sr-only">
        {hoveredEvent
          ? `${hoveredEvent.indicator}, severity ${hoveredEvent.severity}, source ${sourceNames.get(hoveredEvent.sourceId) ?? hoveredEvent.sourceId}`
          : ''}
      </span>
    </section>
  );
}
