import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';
import maplibregl from 'maplibre-gl';
import { CATEGORIES, CATEGORY_LIST } from '../data/categories';
import { EDINBURGH_DEMO_COORDS } from '../services/location';
import type { Coordinates, Place } from '../types/place';

const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const SOURCE_ID = 'scotland-places';
const CLUSTER_LAYER_ID = 'places-clusters';
const CLUSTER_COUNT_LAYER_ID = 'places-cluster-count';
const POINT_LAYER_ID = 'places-unclustered';
const POINT_SELECTED_LAYER_ID = 'places-selected-ring';

export interface MapViewHandle {
  flyTo: (coords: { lat: number; lng: number }, zoom?: number) => void;
}

interface MapViewProps {
  places: Place[];
  userCoords: Coordinates | null;
  isDemoMode: boolean;
  selectedPlaceId: string | null;
  visitedIds: Set<string>;
  onSelectPlace: (place: Place) => void;
  onClearSelection: () => void;
}

const AVATAR_QUIPS = [
  'Ready to thrift! ✨',
  'Matcha time? 🍵',
  'Bookshop hunt! 📚',
  'Cosy cafe break? ☕',
  'Pastry stop? 🥐',
  'Treasure hunting! 🏺',
];

const DOG_QUIPS = [
  'Woof! Treats? 🐾',
  'Sniffing out cafes! 🦴',
  'Carry me! 🤍',
  'Pup cup time? ☕',
  'Let’s go thrift! 🐾',
];

interface VisitorDogSpec {
  id: 'rokky' | 'moli';
  name: string;
  file: string;
  widthPx: number;
  greetings: string[];
}

const VISITOR_DOGS: Record<'rokky' | 'moli', VisitorDogSpec> = {
  rokky: {
    id: 'rokky',
    name: 'Rokky',
    file: 'icons/rokky-avatar.png',
    widthPx: 38,
    greetings: [
      'Hi Angi! 🐾 — Rokky',
      'Hi Shutnik! 🦴 — Rokky',
      'Squirrel?! 🐿️ — Rokky',
      'Playtime! 🐾 — Rokky',
    ],
  },
  moli: {
    id: 'moli',
    name: 'Moli',
    file: 'icons/moli-avatar.png',
    widthPx: 36,
    greetings: [
      'Woof hi! 🤍 — Moli',
      'Cuddles! ✨ — Moli',
      'Hi Angi & Shutnik! 🐾',
      'Treats? 🥐 — Moli',
    ],
  },
};

interface AvatarWidget {
  element: HTMLDivElement;
  destroy: () => void;
}

function buildAvatarElement(isDemoMode: boolean): AvatarWidget {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const avatarSrc = `${normalizedBase}icons/angi-avatar.png`;
  const dogSrc = `${normalizedBase}icons/chihuahua-avatar.png`;

  const root = document.createElement('div');
  root.className = 'avatar-marker';
  root.setAttribute('aria-label', 'Your location');

  root.innerHTML = `
    <div class="avatar-bubble" aria-live="polite"></div>
    <span class="avatar-sparkle sparkle-1" aria-hidden="true">✦</span>
    <span class="avatar-sparkle sparkle-2" aria-hidden="true">✦</span>
    <div class="visitor-layer" aria-hidden="false"></div>
    <div class="avatar-duo">
      <div class="avatar-frame" role="button" tabindex="0" aria-label="Tap Angi">
        <img src="${avatarSrc}" alt="Angi" class="avatar-img" />
      </div>
      <div class="dog-frame" role="button" tabindex="0" aria-label="Tap Shutnik">
        <img src="${dogSrc}" alt="Shutnik" class="dog-img" />
      </div>
    </div>
    <div class="avatar-pulse"></div>
    <div class="avatar-tag">${isDemoMode ? 'Demo' : 'You'}</div>
  `;

  let quipIndex = 0;
  let dogQuipIndex = 0;
  let hideTimer: number | undefined;
  let destroyed = false;
  const activeTimers = new Set<number>();

  const schedule = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      activeTimers.delete(id);
      if (!destroyed) fn();
    }, ms);
    activeTimers.add(id);
    return id;
  };

  const bubble = root.querySelector('.avatar-bubble') as HTMLDivElement | null;
  const frame = root.querySelector('.avatar-frame') as HTMLDivElement | null;
  const dogFrame = root.querySelector('.dog-frame') as HTMLDivElement | null;
  const visitorLayer = root.querySelector('.visitor-layer') as HTMLDivElement | null;

  const restartClass = (el: HTMLElement | null, cls: string) => {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  };

  const showBubble = (text: string) => {
    if (!bubble) return;
    bubble.textContent = text;
    bubble.classList.add('visible');
    if (hideTimer !== undefined) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      bubble.classList.remove('visible');
    }, 2400);
  };

  const triggerAngiJoy = (e: Event) => {
    e.stopPropagation();
    restartClass(frame, 'is-jumping');
    schedule(() => restartClass(dogFrame, 'is-jumping'), 110);
    showBubble(AVATAR_QUIPS[quipIndex % AVATAR_QUIPS.length]);
    quipIndex += 1;
  };

  const triggerDogJoy = (e: Event) => {
    e.stopPropagation();
    restartClass(dogFrame, 'is-jumping');
    schedule(() => restartClass(frame, 'is-jumping'), 90);
    showBubble(DOG_QUIPS[dogQuipIndex % DOG_QUIPS.length]);
    dogQuipIndex += 1;
  };

  if (frame) {
    frame.addEventListener('click', triggerAngiJoy);
    frame.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') triggerAngiJoy(e);
    });
  }

  if (dogFrame) {
    dogFrame.addEventListener('click', triggerDogJoy);
    dogFrame.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') triggerDogJoy(e);
    });
  }

  // Spawn a visiting pup (Rokky or Moli) that trots in, says hi, and zooms off
  const spawnVisitorDog = (spec: VisitorDogSpec, fromLeft: boolean, stopOffsetExtra = 0) => {
    if (!visitorLayer || destroyed) return;

    const startX = fromLeft ? -215 : 215;
    const stopX = fromLeft ? -54 - stopOffsetExtra : 58 + stopOffsetExtra;
    const exitSameSide = Math.random() < 0.45;
    const endX = exitSameSide ? startX : -startX;

    // Both sprites naturally face RIGHT (scaleX = 1)
    const approachDir = fromLeft ? 1 : -1;
    const leaveDir = endX > stopX ? 1 : -1;

    const runner = document.createElement('div');
    runner.className = 'visitor-runner';
    runner.style.transform = `translateX(${startX}px)`;
    runner.style.opacity = '0';

    const greeting = spec.greetings[Math.floor(Math.random() * spec.greetings.length)];

    runner.innerHTML = `
      <div class="visitor-bubble">${greeting}</div>
      <div class="visitor-facing" style="transform: scaleX(${approachDir})">
        <div class="visitor-sprite is-running" role="button" tabindex="0" aria-label="Say hi to ${spec.name}" style="width: ${spec.widthPx}px">
          <img src="${normalizedBase}${spec.file}" alt="${spec.name}" class="visitor-img" />
        </div>
      </div>
    `;

    const sprite = runner.querySelector('.visitor-sprite') as HTMLDivElement | null;
    const facing = runner.querySelector('.visitor-facing') as HTMLDivElement | null;
    const vBubble = runner.querySelector('.visitor-bubble') as HTMLDivElement | null;

    if (sprite) {
      sprite.addEventListener('click', (e) => {
        e.stopPropagation();
        restartClass(sprite, 'is-greeting');
        if (vBubble) {
          vBubble.textContent = `Hehe! 🐾 — ${spec.name}`;
          vBubble.classList.add('visible');
        }
      });
    }

    visitorLayer.appendChild(runner);

    // Act 1: Trot in toward Angi & Shutnik
    requestAnimationFrame(() => {
      if (destroyed) return;
      runner.style.transition = 'transform 2.1s cubic-bezier(0.25, 0.85, 0.35, 1), opacity 0.35s ease';
      runner.style.opacity = '1';
      runner.style.transform = `translateX(${stopX}px)`;
    });

    // Act 2: Stop, say hi, and make Angi & Shutnik bounce back happily
    schedule(() => {
      if (sprite) {
        sprite.classList.remove('is-running');
        restartClass(sprite, 'is-greeting');
      }
      vBubble?.classList.add('visible');
      restartClass(dogFrame, 'is-jumping');
      schedule(() => restartClass(frame, 'is-jumping'), 120);
    }, 2100);

    // Act 3: Turn & zoom away
    schedule(() => {
      vBubble?.classList.remove('visible');
      if (facing) {
        facing.style.transform = `scaleX(${leaveDir})`;
      }
      if (sprite) {
        sprite.classList.remove('is-greeting');
        sprite.classList.add('is-zooming');
      }
      runner.style.transition = 'transform 1.85s cubic-bezier(0.55, 0.08, 0.78, 0.62), opacity 0.45s ease 1.4s';
      runner.style.transform = `translateX(${endX}px)`;
      runner.style.opacity = '0';
    }, 4700);

    // Cleanup DOM node
    schedule(() => {
      runner.remove();
    }, 6750);
  };

  const scheduleNextVisit = (initialDelayMs?: number) => {
    const delay = initialDelayMs ?? 17_000 + Math.random() * 17_000;
    schedule(() => {
      const roll = Math.random();
      const fromLeft = Math.random() < 0.5;
      if (roll < 0.42) {
        spawnVisitorDog(VISITOR_DOGS.rokky, fromLeft);
      } else if (roll < 0.84) {
        spawnVisitorDog(VISITOR_DOGS.moli, fromLeft);
      } else {
        // Pack visit: both Rokky & Moli trot in together!
        spawnVisitorDog(VISITOR_DOGS.rokky, fromLeft, 0);
        schedule(() => spawnVisitorDog(VISITOR_DOGS.moli, !fromLeft, 4), 480);
      }
      scheduleNextVisit();
    }, delay);
  };

  // First cheerful visit ~6 seconds after opening the map so Angi sees them quickly
  scheduleNextVisit(6_000);

  return {
    element: root,
    destroy: () => {
      destroyed = true;
      if (hideTimer !== undefined) window.clearTimeout(hideTimer);
      for (const id of activeTimers) window.clearTimeout(id);
      activeTimers.clear();
    },
  };
}

function declutterBaseMap(map: maplibregl.Map): void {
  const layers = map.getStyle()?.layers ?? [];
  for (const layer of layers) {
    // Hide all generic base-map POIs (offices, schools, clubs, generic shops, etc.)
    // while keeping transit stops/stations (`poi_transit`), street names, and place/water labels.
    if (
      'source-layer' in layer &&
      layer['source-layer'] === 'poi' &&
      layer.id !== 'poi_transit'
    ) {
      map.setLayoutProperty(layer.id, 'visibility', 'none');
    }
  }

  // Show bus & train stations cleanly when zoomed in
  if (map.getLayer('poi_transit')) {
    map.setLayerZoomRange('poi_transit', 13, 24);
  }
}

function createEmojiPinImage(
  emoji: string,
  color: string,
  colorDark: string,
  visited: boolean,
): ImageData {
  const width = 76; // Rendered at 2x pixelRatio -> 38x44px sleek teardrop pin
  const height = 88;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return new ImageData(width, height);
  }

  const cx = width / 2;
  const cy = 34;
  const outerR = 26;
  const tipY = 78;

  // Sleek teardrop map pin silhouette with subtle category gradient + soft drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(28, 22, 19, 0.26)';
  ctx.shadowBlur = 9;
  ctx.shadowOffsetY = 4;

  const grad = ctx.createLinearGradient(cx, cy - outerR, cx, tipY);
  if (visited) {
    grad.addColorStop(0, '#E7B95A');
    grad.addColorStop(1, '#C5912E');
  } else {
    grad.addColorStop(0, color);
    grad.addColorStop(1, colorDark);
  }

  ctx.beginPath();
  ctx.arc(cx, cy, outerR, Math.PI * 0.2, Math.PI * 0.8, true);
  ctx.quadraticCurveTo(cx - outerR * 0.65, cy + outerR * 1.15, cx, tipY);
  ctx.quadraticCurveTo(cx + outerR * 0.65, cy + outerR * 1.15, cx + outerR * Math.cos(Math.PI * 0.2), cy + outerR * Math.sin(Math.PI * 0.2));
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // Thin luminous outer rim for crisp separation over any map tile
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, Math.PI * 0.2, Math.PI * 0.8, true);
  ctx.quadraticCurveTo(cx - outerR * 0.65, cy + outerR * 1.15, cx, tipY);
  ctx.quadraticCurveTo(cx + outerR * 0.65, cy + outerR * 1.15, cx + outerR * Math.cos(Math.PI * 0.2), cy + outerR * Math.sin(Math.PI * 0.2));
  ctx.closePath();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = 'rgba(255, 253, 249, 0.92)';
  ctx.stroke();

  // Crisp pure white inner medallion so the color emoji pops cleanly
  ctx.beginPath();
  ctx.arc(cx, cy, 19.5, 0, Math.PI * 2);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  // Native color emoji centered inside medallion
  ctx.font = '24px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, cx, cy + 1.5);

  // Small emerald checkmark badge in top-right when visited
  if (visited) {
    ctx.beginPath();
    ctx.arc(cx + 19, cy - 18, 9.5, 0, Math.PI * 2);
    ctx.fillStyle = '#1F6B6B';
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx + 15, cy - 18);
    ctx.lineTo(cx + 18, cy - 15);
    ctx.lineTo(cx + 23, cy - 21);
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();
  }

  return ctx.getImageData(0, 0, width, height);
}

function registerEmojiPinSprites(map: maplibregl.Map): void {
  for (const cat of CATEGORY_LIST) {
    const normalId = `pin-${cat.id}`;
    if (!map.hasImage(normalId)) {
      map.addImage(normalId, createEmojiPinImage(cat.emoji, cat.color, cat.colorDark, false), {
        pixelRatio: 2,
      });
    }

    const visitedId = `pin-${cat.id}-visited`;
    if (!map.hasImage(visitedId)) {
      map.addImage(visitedId, createEmojiPinImage(cat.emoji, cat.color, cat.colorDark, true), {
        pixelRatio: 2,
      });
    }
  }
}

function placesToGeoJSON(places: Place[], visitedIds: Set<string>) {
  return {
    type: 'FeatureCollection' as const,
    features: places.map((place) => {
      const isVisited = visitedIds.has(place.id);
      return {
        type: 'Feature' as const,
        geometry: {
          type: 'Point' as const,
          coordinates: [place.lng, place.lat] as [number, number],
        },
        properties: {
          id: place.id,
          name: place.name,
          category: place.category,
          color: CATEGORIES[place.category].color,
          icon: isVisited ? `pin-${place.category}-visited` : `pin-${place.category}`,
          visited: isVisited ? 1 : 0,
        },
      };
    }),
  };
}

export const MapView = forwardRef<MapViewHandle, MapViewProps>(function MapView(
  {
    places,
    userCoords,
    isDemoMode,
    selectedPlaceId,
    visitedIds,
    onSelectPlace,
    onClearSelection,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const avatarMarkerRef = useRef<maplibregl.Marker | null>(null);
  const avatarDestroyRef = useRef<(() => void) | null>(null);
  const hasCenteredInitiallyRef = useRef(false);
  const placesByIdRef = useRef<Map<string, Place>>(new Map());
  const latestPlacesRef = useRef<Place[]>(places);
  const latestVisitedIdsRef = useRef<Set<string>>(visitedIds);
  const onSelectPlaceRef = useRef(onSelectPlace);
  const onClearSelectionRef = useRef(onClearSelection);

  latestPlacesRef.current = places;
  latestVisitedIdsRef.current = visitedIds;
  onSelectPlaceRef.current = onSelectPlace;
  onClearSelectionRef.current = onClearSelection;

  useEffect(() => {
    const lookup = new Map<string, Place>();
    for (const p of places) lookup.set(p.id, p);
    placesByIdRef.current = lookup;
  }, [places]);

  useImperativeHandle(ref, () => ({
    flyTo: (coords, zoom = 15) => {
      mapRef.current?.flyTo({
        center: [coords.lng, coords.lat],
        zoom,
        duration: 850,
        essential: true,
      });
    },
  }));

  // Initialize MapLibre map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: MAP_STYLE_URL,
      center: [EDINBURGH_DEMO_COORDS.lng, EDINBURGH_DEMO_COORDS.lat],
      zoom: 13.5,
      attributionControl: false,
    });

    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    map.on('load', () => {
      declutterBaseMap(map);
      registerEmojiPinSprites(map);

      map.addSource(SOURCE_ID, {
        type: 'geojson',
        data: placesToGeoJSON(latestPlacesRef.current, latestVisitedIdsRef.current),
        cluster: true,
        clusterMaxZoom: 13,
        clusterRadius: 46,
      });

      map.addLayer({
        id: CLUSTER_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#241E1A',
          'circle-radius': ['step', ['get', 'point_count'], 18, 15, 22, 50, 27],
          'circle-stroke-width': 3,
          'circle-stroke-color': '#FAF6F0',
        },
      });

      map.addLayer({
        id: CLUSTER_COUNT_LAYER_ID,
        type: 'symbol',
        source: SOURCE_ID,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 12,
        },
        paint: {
          'text-color': '#FAF6F0',
        },
      });

      map.addLayer({
        id: POINT_SELECTED_LAYER_ID,
        type: 'circle',
        source: SOURCE_ID,
        filter: ['==', ['get', 'id'], ''],
        paint: {
          'circle-radius': 18,
          'circle-color': 'rgba(200, 70, 107, 0.22)',
          'circle-stroke-width': 2.5,
          'circle-stroke-color': '#C8466B',
        },
      });

      map.addLayer({
        id: POINT_LAYER_ID,
        type: 'symbol',
        source: SOURCE_ID,
        filter: ['!', ['has', 'point_count']],
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-anchor': 'bottom',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.68, 13, 0.88, 16, 1.05],
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
        },
      });

      map.on('click', CLUSTER_LAYER_ID, async (e) => {
        const feature = e.features?.[0];
        if (!feature || feature.geometry.type !== 'Point') return;
        const clusterId = feature.properties?.cluster_id as number | undefined;
        if (clusterId === undefined) return;
        const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
        if (!source) return;
        try {
          const zoom = await source.getClusterExpansionZoom(clusterId);
          map.easeTo({
            center: feature.geometry.coordinates as [number, number],
            zoom: Math.min(zoom + 0.5, 16),
            duration: 500,
          });
        } catch {
          // Ignore expansion errors if source updated mid-click
        }
      });

      map.on('click', POINT_LAYER_ID, (e) => {
        const feature = e.features?.[0];
        const id = feature?.properties?.id as string | undefined;
        if (!id) return;
        const place = placesByIdRef.current.get(id);
        if (!place) return;
        avatarMarkerRef.current
          ?.getElement()
          .querySelector('.avatar-bubble')
          ?.classList.remove('visible');
        onSelectPlaceRef.current(place);
        map.easeTo({
          center: [place.lng, place.lat],
          zoom: Math.max(map.getZoom(), 14.5),
          duration: 450,
        });
      });

      map.on('click', (e) => {
        const hit = map.queryRenderedFeatures(e.point, {
          layers: [POINT_LAYER_ID, CLUSTER_LAYER_ID],
        });
        if (hit.length === 0) {
          onClearSelectionRef.current();
        }
      });

      map.on('mouseenter', POINT_LAYER_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', POINT_LAYER_ID, () => {
        map.getCanvas().style.cursor = '';
      });
      map.on('mouseenter', CLUSTER_LAYER_ID, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', CLUSTER_LAYER_ID, () => {
        map.getCanvas().style.cursor = '';
      });
    });

    mapRef.current = map;

    return () => {
      avatarDestroyRef.current?.();
      avatarDestroyRef.current = null;
      avatarMarkerRef.current?.remove();
      avatarMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update GeoJSON data whenever filtered places or visited set changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(placesToGeoJSON(places, visitedIds));
    }
  }, [places, visitedIds]);

  // Highlight selected place ring
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer(POINT_SELECTED_LAYER_ID)) return;
    map.setFilter(POINT_SELECTED_LAYER_ID, ['==', ['get', 'id'], selectedPlaceId ?? '']);
  }, [selectedPlaceId]);

  // Update cartoon avatar marker on user coordinates change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !userCoords) return;

    if (!avatarMarkerRef.current) {
      const widget = buildAvatarElement(isDemoMode);
      avatarDestroyRef.current = widget.destroy;
      avatarMarkerRef.current = new maplibregl.Marker({
        element: widget.element,
        anchor: 'bottom',
      })
        .setLngLat([userCoords.lng, userCoords.lat])
        .addTo(map);
    } else {
      avatarMarkerRef.current.setLngLat([userCoords.lng, userCoords.lat]);
      const tag = avatarMarkerRef.current.getElement().querySelector('.avatar-tag');
      if (tag) {
        tag.textContent = isDemoMode ? 'Demo' : 'You';
      }
    }

    if (!hasCenteredInitiallyRef.current) {
      hasCenteredInitiallyRef.current = true;
      map.jumpTo({
        center: [userCoords.lng, userCoords.lat],
        zoom: 14,
      });
    }
  }, [userCoords, isDemoMode]);

  return <div ref={containerRef} className="map-canvas" />;
});
