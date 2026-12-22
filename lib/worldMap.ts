import { feature, mesh } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { Geometry, Position } from 'geojson';
import * as THREE from 'three';
import countriesAtlas from 'world-atlas/countries-110m.json';
import { latLonToVec3 } from './utils';

type CountriesTopology = Topology<{
  countries: GeometryCollection;
  land: GeometryCollection;
}>;

const ATLAS = countriesAtlas as unknown as CountriesTopology;

function projectXY(lon: number, lat: number, width: number, height: number): [number, number] {
  return [((lon + 180) / 360) * width, ((90 - lat) / 180) * height];
}

function drawRing(
  ctx: CanvasRenderingContext2D,
  ring: Position[],
  width: number,
  height: number
) {
  if (ring.length < 2) return;
  let prevLon = ring[0][0];
  let [x, y] = projectXY(prevLon, ring[0][1], width, height);
  ctx.moveTo(x, y);
  for (let i = 1; i < ring.length; i++) {
    const lon = ring[i][0];
    const lat = ring[i][1];
    [x, y] = projectXY(lon, lat, width, height);
    // Avoid drawing streaks across the antimeridian wrap.
    if (Math.abs(lon - prevLon) > 180) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
    prevLon = lon;
  }
  ctx.closePath();
}

function traceGeometry(
  ctx: CanvasRenderingContext2D,
  geom: Geometry,
  width: number,
  height: number
) {
  if (geom.type === 'Polygon') {
    for (const ring of geom.coordinates) {
      drawRing(ctx, ring, width, height);
    }
  } else if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates) {
      for (const ring of poly) {
        drawRing(ctx, ring, width, height);
      }
    }
  }
}

export interface EarthTextures {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  dispose: () => void;
}

/**
 * Generate matching equirectangular albedo and roughness textures from
 * Natural Earth 110m country geometry so ocean and land separate cleanly
 * under scene lighting. Aligns with latLonToVec3 / Three.js SphereGeometry.
 */
export function createEarthTextures(width = 2048, height = 1024): EarthTextures {
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = width;
  colorCanvas.height = height;
  const ctx = colorCanvas.getContext('2d');

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = width;
  roughCanvas.height = height;
  const rctx = roughCanvas.getContext('2d');

  if (ctx && rctx) {
    // Deep ocean base gradient
    const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
    oceanGrad.addColorStop(0, '#05070c');
    oceanGrad.addColorStop(0.5, '#080d15');
    oceanGrad.addColorStop(1, '#04060a');
    ctx.fillStyle = oceanGrad;
    ctx.fillRect(0, 0, width, height);

    // Subtle ocean tactical grid dots every 10°
    ctx.fillStyle = 'rgba(100, 140, 175, 0.18)';
    for (let lat = -80; lat <= 80; lat += 10) {
      for (let lon = -180; lon < 180; lon += 10) {
        const [gx, gy] = projectXY(lon, lat, width, height);
        ctx.fillRect(gx - 0.6, gy - 0.6, 1.2, 1.2);
      }
    }

    // Roughness base: keep ocean subtle/semi-matte so lighting stays tactical without harsh glare
    rctx.fillStyle = '#b4b4b4';
    rctx.fillRect(0, 0, width, height);

    // Draw landmass fills
    const land = feature(ATLAS, ATLAS.objects.land);
    ctx.save();
    ctx.beginPath();
    for (const f of land.features) {
      if (f.geometry) traceGeometry(ctx, f.geometry, width, height);
    }
    ctx.fillStyle = '#263d5c';
    ctx.fill('evenodd');

    // Clip to land for a subtle tactical dot-matrix texture inside continents
    ctx.clip('evenodd');
    ctx.fillStyle = 'rgba(148, 184, 216, 0.14)';
    const step = 6;
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        ctx.fillRect(x, y, 1.5, 1.5);
      }
    }
    ctx.restore();

    // Paint land rougher (matte) on the roughness map
    rctx.beginPath();
    for (const f of land.features) {
      if (f.geometry) traceGeometry(rctx, f.geometry, width, height);
    }
    rctx.fillStyle = '#d8d8d8';
    rctx.fill('evenodd');

    // Country interior borders (soft)
    const borders = mesh(ATLAS, ATLAS.objects.countries, (a, b) => a !== b);
    ctx.beginPath();
    for (const line of borders.coordinates) {
      if (line.length < 2) continue;
      let prevLon = line[0][0];
      let [x, y] = projectXY(prevLon, line[0][1], width, height);
      ctx.moveTo(x, y);
      for (let i = 1; i < line.length; i++) {
        const lon = line[i][0];
        const lat = line[i][1];
        [x, y] = projectXY(lon, lat, width, height);
        if (Math.abs(lon - prevLon) > 180) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        prevLon = lon;
      }
    }
    ctx.strokeStyle = 'rgba(110, 150, 190, 0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Coastlines (crisp outer edge)
    const coast = mesh(ATLAS, ATLAS.objects.countries, (a, b) => a === b);
    ctx.beginPath();
    for (const line of coast.coordinates) {
      if (line.length < 2) continue;
      let prevLon = line[0][0];
      let [x, y] = projectXY(prevLon, line[0][1], width, height);
      ctx.moveTo(x, y);
      for (let i = 1; i < line.length; i++) {
        const lon = line[i][0];
        const lat = line[i][1];
        [x, y] = projectXY(lon, lat, width, height);
        if (Math.abs(lon - prevLon) > 180) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        prevLon = lon;
      }
    }
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = 2;
  roughnessMap.needsUpdate = true;

  return {
    map,
    roughnessMap,
    dispose: () => {
      map.dispose();
      roughnessMap.dispose();
    },
  };
}

function appendLineStringSegments(
  coords: Position[],
  radius: number,
  out: number[]
) {
  for (let i = 1; i < coords.length; i++) {
    const [lon1, lat1] = coords[i - 1];
    const [lon2, lat2] = coords[i];
    if (Math.abs(lon2 - lon1) > 180) continue;
    const a = latLonToVec3(lat1, lon1, radius);
    const b = latLonToVec3(lat2, lon2, radius);
    out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  }
}

/**
 * Build crisp 3D LineSegments geometry positions for coastlines and country
 * borders, aligned identically with SphereGeometry and latLonToVec3.
 */
export function buildVectorBorders(radius: number): {
  coastlines: Float32Array;
  borders: Float32Array;
} {
  const coastPts: number[] = [];
  const coast = mesh(ATLAS, ATLAS.objects.countries, (a, b) => a === b);
  for (const line of coast.coordinates) {
    appendLineStringSegments(line, radius, coastPts);
  }

  const borderPts: number[] = [];
  const inner = mesh(ATLAS, ATLAS.objects.countries, (a, b) => a !== b);
  for (const line of inner.coordinates) {
    appendLineStringSegments(line, radius, borderPts);
  }

  return {
    coastlines: new Float32Array(coastPts),
    borders: new Float32Array(borderPts),
  };
}
