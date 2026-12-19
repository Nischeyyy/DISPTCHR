'use client';

import * as React from 'react';
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from 'framer-motion';
import { AlignLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface TocItem {
  /** Unique identifier matching the target section id */
  id: string;
  /** Visible heading label */
  label: string;
  /** Nesting depth (0 = top-level, 1 = sub-section, 2 = nested sub-section) */
  depth?: number;
  /** Optional anchor href (defaults to `#${id}`) */
  href?: string;
}

export interface FlightPathTocProps
  extends Omit<React.HTMLAttributes<HTMLElement>, 'onSelect'> {
  /** Ordered list of table-of-contents headings */
  items?: TocItem[];
  /** Controlled active heading id */
  activeId?: string;
  /** Initial active heading id in uncontrolled mode */
  defaultActiveId?: string;
  /** Callback fired when a heading is selected */
  onSelect?: (id: string, item: TocItem) => void;
  renderStatus?: (item: TocItem) => React.ReactNode;
  /** Heading title displayed above the flight path */
  title?: string;
  /** Show the header icon and title */
  showHeader?: boolean;
  /** Show the compact section index counter (e.g. 02/08) in the header */
  showProgress?: boolean;
  /** Show the luminous fading contrail with soft glow behind the airplane */
  showContrail?: boolean;
  /** Show a subtle gliding surface highlight behind the active heading */
  showActiveHighlight?: boolean;
  /** Turn the airplane nose smoothly into the direction of travel and keep it pointed up or down */
  rotateAlongPath?: boolean;
  /** Automatically track document headings with matching DOM ids on scroll */
  enableScrollSpy?: boolean;
  /** Color theme override ('auto' follows Tailwind dark class) */
  theme?: 'auto' | 'light' | 'dark';
}

export const DEFAULT_TOC_ITEMS: TocItem[] = [
  { id: 'installation', label: 'Installation', depth: 0 },
  { id: 'prerequisites', label: 'Prerequisites', depth: 1 },
  { id: 'installation-steps', label: 'Installation Steps', depth: 1 },
  { id: 'configuration', label: 'Configuration', depth: 1 },
  { id: 'usage', label: 'Usage', depth: 0 },
  { id: 'customizing-content', label: 'Customizing Content', depth: 1 },
  { id: 'submenu-content', label: 'Submenu Content', depth: 2 },
  { id: 'features', label: 'Features', depth: 0 },
];

// Measured proportional geometry (scaled 1:1 from 720x560 reference)
const ROW_PITCH = 40;
const TOP_STUB = 14;
const RAIL_BASE_X = 14;
const INDENT_STEP = 16;
const BEND_VERTICAL_PAD = 10;
const CORNER_FILLET = 5.5;
const NODE_RADIUS = 4.2;
const CONTRAIL_SPAN = 60;

// Framer Motion critically damped spring configs for flight & aerodynamic heading
const FLIGHT_SPRING = {
  stiffness: 205,
  damping: 26,
  mass: 0.9,
};

const HEADING_SPRING = {
  stiffness: 280,
  damping: 26,
  mass: 0.65,
};

const SCOPED_THEME_CSS = `
[data-flight-toc-root] {
  --toc-header: #71717a;
  --toc-counter: #a1a1aa;
  --toc-text-inactive: #71717a;
  --toc-text-hover: #27272a;
  --toc-text-active: #09090b;
  --toc-row-active-bg: rgba(9, 9, 11, 0.045);
  --toc-row-active-border: rgba(9, 9, 11, 0.07);
  --toc-line-visited: #a1a1aa;
  --toc-line-future: #d4d4d8;
  --toc-contrail: #18181b;
  --toc-node-visited: #71717a;
  --toc-node-future: #a1a1aa;
  --toc-node-hover: #18181b;
  --toc-plane: #09090b;
}

.dark [data-flight-toc-root][data-theme="auto"],
[data-flight-toc-root][data-theme="dark"] {
  --toc-header: #909090;
  --toc-counter: #666666;
  --toc-text-inactive: #939393;
  --toc-text-hover: #e5e5e5;
  --toc-text-active: #ffffff;
  --toc-row-active-bg: rgba(255, 255, 255, 0.045);
  --toc-row-active-border: rgba(255, 255, 255, 0.07);
  --toc-line-visited: #434343;
  --toc-line-future: #434343;
  --toc-contrail: #f4f4f5;
  --toc-node-visited: #444444;
  --toc-node-future: #454545;
  --toc-node-hover: #d4d4d4;
  --toc-plane: #ffffff;
}
`;

interface Point2D {
  x: number;
  y: number;
}

interface ComputedNode {
  id: string;
  depth: number;
  x: number;
  y: number;
  approxArcLength: number;
}

interface FlightGeometry {
  nodes: ComputedNode[];
  pathD: string;
  approxTotalLength: number;
  svgWidth: number;
  svgHeight: number;
}

function buildFilletedPath(vertices: Point2D[], radius: number): string {
  if (vertices.length === 0) return '';
  if (vertices.length === 1) return `M ${vertices[0].x} ${vertices[0].y}`;

  const cmds: string[] = [
    `M ${vertices[0].x.toFixed(2)} ${vertices[0].y.toFixed(2)}`,
  ];

  for (let i = 1; i < vertices.length - 1; i++) {
    const prev = vertices[i - 1];
    const curr = vertices[i];
    const next = vertices[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;

    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);

    if (len1 < 0.01 || len2 < 0.01) {
      cmds.push(`L ${curr.x.toFixed(2)} ${curr.y.toFixed(2)}`);
      continue;
    }

    const u1x = v1x / len1;
    const u1y = v1y / len1;
    const u2x = v2x / len2;
    const u2y = v2y / len2;

    if (u1x * u2x + u1y * u2y > 0.999) {
      cmds.push(`L ${curr.x.toFixed(2)} ${curr.y.toFixed(2)}`);
      continue;
    }

    const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
    const pInX = curr.x - u1x * r;
    const pInY = curr.y - u1y * r;
    const pOutX = curr.x + u2x * r;
    const pOutY = curr.y + u2y * r;

    cmds.push(`L ${pInX.toFixed(2)} ${pInY.toFixed(2)}`);
    cmds.push(
      `Q ${curr.x.toFixed(2)} ${curr.y.toFixed(2)} ${pOutX.toFixed(2)} ${pOutY.toFixed(2)}`
    );
  }

  const last = vertices[vertices.length - 1];
  cmds.push(`L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`);
  return cmds.join(' ');
}

function buildFlightGeometry(items: TocItem[]): FlightGeometry {
  if (items.length === 0) {
    return {
      nodes: [],
      pathD: '',
      approxTotalLength: 0,
      svgWidth: 48,
      svgHeight: 40,
    };
  }

  let maxDepth = 0;
  const rawPoints = items.map((item, idx) => {
    const depth = Math.max(0, Math.min(4, item.depth ?? 0));
    if (depth > maxDepth) maxDepth = depth;
    return {
      id: item.id,
      depth,
      x: RAIL_BASE_X + depth * INDENT_STEP,
      y: TOP_STUB + idx * ROW_PITCH + ROW_PITCH / 2,
    };
  });

  const startX = rawPoints[0].x;
  const startY = Math.max(2, rawPoints[0].y - TOP_STUB - 6);
  const vertices: Point2D[] = [{ x: startX, y: startY }];
  let cumulativeLen = 0;

  const pushVertex = (nx: number, ny: number) => {
    const prev = vertices[vertices.length - 1];
    cumulativeLen += Math.hypot(nx - prev.x, ny - prev.y);
    vertices.push({ x: nx, y: ny });
  };

  const nodes: ComputedNode[] = [];

  rawPoints.forEach((pt, idx) => {
    if (idx === 0) {
      pushVertex(pt.x, pt.y);
      nodes.push({ ...pt, approxArcLength: cumulativeLen });
      return;
    }

    const prev = rawPoints[idx - 1];
    if (pt.x === prev.x) {
      pushVertex(pt.x, pt.y);
    } else {
      pushVertex(prev.x, prev.y + BEND_VERTICAL_PAD);
      pushVertex(pt.x, pt.y - BEND_VERTICAL_PAD);
      pushVertex(pt.x, pt.y);
    }

    nodes.push({ ...pt, approxArcLength: cumulativeLen });
  });

  const lastY = rawPoints[rawPoints.length - 1].y;
  const svgWidth = RAIL_BASE_X + maxDepth * INDENT_STEP + 20;
  const svgHeight = lastY + ROW_PITCH / 2 + 6;

  return {
    nodes,
    pathD: buildFilletedPath(vertices, CORNER_FILLET),
    approxTotalLength: cumulativeLen,
    svgWidth,
    svgHeight,
  };
}

/** Shortest signed angular delta in [-180, 180] degrees */
function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 180) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

/** Binary-search exact arc length on a strictly monotonic-Y SVG path */
function findArcLengthAtY(
  pathEl: SVGPathElement,
  targetY: number,
  totalLength: number
): number {
  let lo = 0;
  let hi = totalLength;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) * 0.5;
    const pt = pathEl.getPointAtLength(mid);
    if (pt.y < targetY) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) * 0.5;
}

function formatTwoDigit(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

interface FlightSvgLayerProps {
  geometry: FlightGeometry;
  uid: string;
  showContrail: boolean;
  measurePathRef: React.MutableRefObject<SVGPathElement | null>;
  visitedPathRef: React.MutableRefObject<SVGPathElement | null>;
  contrailPathRef: React.MutableRefObject<SVGPathElement | null>;
  contrailGradRef: React.MutableRefObject<SVGLinearGradientElement | null>;
  futureCutoutRef: React.MutableRefObject<SVGPathElement | null>;
  planeGroupRef: React.MutableRefObject<SVGGElement | null>;
  planeCutoutRef: React.MutableRefObject<SVGCircleElement | null>;
  nodeCircleRefs: React.MutableRefObject<Array<SVGCircleElement | null>>;
}

/**
 * Memoized static SVG canvas: React NEVER overwrites imperative spring-driven
 * transform / stroke-dashoffset / waypoint attributes on activeId changes,
 * completely eliminating any 1-frame teleport flash on click.
 */
const FlightSvgLayer = React.memo(function FlightSvgLayer({
  geometry,
  uid,
  showContrail,
  measurePathRef,
  visitedPathRef,
  contrailPathRef,
  contrailGradRef,
  futureCutoutRef,
  planeGroupRef,
  planeCutoutRef,
  nodeCircleRefs,
}: FlightSvgLayerProps) {
  const futureMaskId = `toc-future-mask-${uid}`;
  const visitedMaskId = `toc-visited-mask-${uid}`;
  const contrailGradId = `toc-contrail-grad-${uid}`;
  const contrailGlowId = `toc-contrail-glow-${uid}`;

  return (
    <svg
      aria-hidden="true"
      width={geometry.svgWidth}
      height={geometry.svgHeight}
      viewBox={`0 0 ${geometry.svgWidth} ${geometry.svgHeight}`}
      className="pointer-events-none absolute left-0 top-0 z-10 overflow-visible"
    >
      <defs>
        <linearGradient
          ref={contrailGradRef}
          id={contrailGradId}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2="0"
          y2="60"
        >
          <stop offset="0%" stopColor="var(--toc-contrail)" stopOpacity="0" />
          <stop offset="100%" stopColor="var(--toc-contrail)" stopOpacity="1" />
        </linearGradient>

        <filter
          id={contrailGlowId}
          filterUnits="userSpaceOnUse"
          x="-20" y="-20" width={geometry.svgWidth + 40} height={geometry.svgHeight + 40}
        >
          <feGaussianBlur stdDeviation="1.6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>

        <mask id={futureMaskId} maskUnits="userSpaceOnUse" x="-20" y="-20" width={geometry.svgWidth + 40} height={geometry.svgHeight + 40}>
          <rect
            x="-20"
            y="-20"
            width={geometry.svgWidth + 40}
            height={geometry.svgHeight + 40}
            fill="white"
          />
          <path
            ref={futureCutoutRef}
            d={geometry.pathD}
            fill="none"
            stroke="black"
            strokeWidth="6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {geometry.nodes.map((node) => (
            <circle
              key={`fm-${node.id}`}
              cx={node.x}
              cy={node.y}
              r={NODE_RADIUS + 0.5}
              fill="black"
            />
          ))}
          <circle ref={planeCutoutRef} cx="0" cy="0" r="10.5" fill="black" />
        </mask>

        <mask id={visitedMaskId} maskUnits="userSpaceOnUse" x="-20" y="-20" width={geometry.svgWidth + 40} height={geometry.svgHeight + 40}>
          <rect
            x="-20"
            y="-20"
            width={geometry.svgWidth + 40}
            height={geometry.svgHeight + 40}
            fill="white"
          />
          {geometry.nodes.map((node) => (
            <circle
              key={`vm-${node.id}`}
              cx={node.x}
              cy={node.y}
              r={NODE_RADIUS - 0.4}
              fill="black"
            />
          ))}
        </mask>
      </defs>

      {/* Hidden geometry path used strictly for accurate getTotalLength / getPointAtLength */}
      <path
        ref={measurePathRef}
        d={geometry.pathD}
        fill="none"
        stroke="none"
      />

      {/* Layer 1: Future dashed flight path */}
      <path
        d={geometry.pathD}
        fill="none"
        stroke="var(--toc-line-future)"
        strokeWidth="1.5"
        strokeDasharray="4 4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        mask={`url(#${futureMaskId})`}
      />

      {/* Layer 2: Flown solid flight path */}
      <path
        ref={visitedPathRef}
        d={geometry.pathD}
        fill="none"
        stroke="var(--toc-line-visited)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        mask={`url(#${visitedMaskId})`}
      />

      {/* Layer 3: Luminous contrail with soft bloom immediately behind the airplane */}
      {showContrail && (
        <path
          ref={contrailPathRef}
          d={geometry.pathD}
          fill="none"
          stroke={`url(#${contrailGradId})`}
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          filter={`url(#${contrailGlowId})`}
        />
      )}

      {/* Layer 4: Waypoint circles at each heading (styled imperatively at 60fps) */}
      {geometry.nodes.map((node, idx) => (
        <circle
          key={`node-${node.id}`}
          ref={(el) => {
            nodeCircleRefs.current[idx] = el;
          }}
          cx={node.x}
          cy={node.y}
          r={NODE_RADIUS}
          fill="none"
          stroke="var(--toc-node-future)"
          strokeWidth="1.5"
        />
      ))}

      {/* Layer 5: Top-down commercial airplane indicator */}
      <g ref={planeGroupRef}>
        <path
          d="M 0 11.2 C -1.1 11.2 -1.75 10.1 -1.75 8.4 L -1.75 2.6 L -9.9 -0.9 C -10.6 -1.22 -10.85 -1.95 -10.55 -2.62 C -10.3 -3.18 -9.75 -3.4 -9.1 -3.18 L -1.75 -1.0 L -1.75 -6.3 L -4.5 -8.1 C -4.9 -8.35 -5.0 -8.82 -4.78 -9.22 C -4.58 -9.58 -4.18 -9.7 -3.78 -9.55 L 0 -8.5 L 3.78 -9.55 C 4.18 -9.7 4.58 -9.58 4.78 -9.22 C 5.0 -8.82 4.9 -8.35 4.5 -8.1 L 1.75 -6.3 L 1.75 -1.0 L 9.1 -3.18 C 9.75 -3.4 10.3 -3.18 10.55 -2.62 C 10.85 -1.95 10.6 -1.22 9.9 -0.9 L 1.75 2.6 L 1.75 8.4 C 1.75 10.1 1.1 11.2 0 11.2 Z"
          fill="var(--toc-plane)"
        />
      </g>
    </svg>
  );
});

const FlightPathToc = React.forwardRef<HTMLElement, FlightPathTocProps>(
  (
    {
      items = DEFAULT_TOC_ITEMS,
      activeId,
      defaultActiveId = 'prerequisites',
      onSelect,
      renderStatus,
      title = 'On This Page',
      showHeader = true,
      showProgress = true,
      showContrail = true,
      showActiveHighlight = true,
      rotateAlongPath = true,
      enableScrollSpy = false,
      theme = 'auto',
      className,
      style,
      ...rest
    },
    ref
  ) => {
    const rawId = React.useId();
    const uid = rawId.replace(/:/g, '');
    const prefersReducedMotion = Boolean(useReducedMotion());

    const safeItems = items.length > 0 ? items : DEFAULT_TOC_ITEMS;
    const initialActive =
      defaultActiveId && safeItems.some((item) => item.id === defaultActiveId)
        ? defaultActiveId
        : safeItems[0].id;

    const [internalActiveId, setInternalActiveId] =
      React.useState<string>(initialActive);
    const [hoveredIndex, setHoveredIndex] = React.useState<number | null>(null);
    const currentActiveId = activeId ?? internalActiveId;

    const geometry = React.useMemo(
      () => buildFlightGeometry(safeItems),
      [safeItems]
    );

    const activeIndex = React.useMemo(() => {
      const found = safeItems.findIndex((item) => item.id === currentActiveId);
      return found >= 0 ? found : 0;
    }, [safeItems, currentActiveId]);

    const targetNode = geometry.nodes[activeIndex] ?? geometry.nodes[0];

    // Framer Motion springs for silky flight along path & continuous nose heading
    const targetLenMV = useMotionValue<number>(
      targetNode?.approxArcLength ?? 0
    );
    const flightLenSpring = useSpring(targetLenMV, FLIGHT_SPRING);

    const targetAngleMV = useMotionValue<number>(0);
    const headingSpring = useSpring(targetAngleMV, HEADING_SPRING);

    // Imperative SVG refs for 60fps zero-rerender rendering
    const measurePathRef = React.useRef<SVGPathElement | null>(null);
    const visitedPathRef = React.useRef<SVGPathElement | null>(null);
    const contrailPathRef = React.useRef<SVGPathElement | null>(null);
    const contrailGradRef = React.useRef<SVGLinearGradientElement | null>(null);
    const futureCutoutRef = React.useRef<SVGPathElement | null>(null);
    const planeGroupRef = React.useRef<SVGGElement | null>(null);
    const planeCutoutRef = React.useRef<SVGCircleElement | null>(null);
    const nodeCircleRefs = React.useRef<Array<SVGCircleElement | null>>([]);
    const buttonRefs = React.useRef<Array<HTMLButtonElement | null>>([]);

    const exactArcLengthsRef = React.useRef<number[]>(
      geometry.nodes.map((n) => n.approxArcLength)
    );
    // Persistent flight direction: +1 = downward (nose down 0 deg), -1 = upward (nose up 180 deg)
    const lastDirRef = React.useRef<1 | -1>(1);
    const prevActiveIndexRef = React.useRef<number>(activeIndex);
    const unwrappedAngleRef = React.useRef<number>(0);
    const hoveredIndexRef = React.useRef<number | null>(null);
    const hasMountedRef = React.useRef<boolean>(false);

    hoveredIndexRef.current = hoveredIndex;

    const setSmoothHeading = React.useCallback(
      (desiredDeg: number, immediate = false) => {
        const delta = shortestAngleDelta(unwrappedAngleRef.current, desiredDeg);
        const nextUnwrapped = unwrappedAngleRef.current + delta;
        unwrappedAngleRef.current = nextUnwrapped;
        if (immediate || prefersReducedMotion) {
          targetAngleMV.jump(nextUnwrapped);
          headingSpring.jump(nextUnwrapped);
        } else {
          targetAngleMV.set(nextUnwrapped);
        }
      },
      [headingSpring, prefersReducedMotion, targetAngleMV]
    );

    const renderFlightFrame = React.useCallback(
      (len: number, angleDeg: number) => {
        const pathEl = measurePathRef.current;
        if (!pathEl) return;

        const total = pathEl.getTotalLength();
        if (total <= 0) return;

        const clamped = Math.max(0, Math.min(total, len));
        const pt = pathEl.getPointAtLength(clamped);

        const speed = Math.abs(flightLenSpring.getVelocity());
        const liftScale =
          prefersReducedMotion || !rotateAlongPath
            ? 1
            : 1 + Math.min(0.08, (speed / 850) * 0.08);

        if (planeGroupRef.current) {
          const transformStr = rotateAlongPath
            ? `translate(${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) rotate(${angleDeg.toFixed(2)}) scale(${liftScale.toFixed(3)})`
            : `translate(${pt.x.toFixed(2)}, ${pt.y.toFixed(2)})`;
          planeGroupRef.current.setAttribute('transform', transformStr);
        }

        if (planeCutoutRef.current) {
          planeCutoutRef.current.setAttribute('cx', pt.x.toFixed(2));
          planeCutoutRef.current.setAttribute('cy', pt.y.toFixed(2));
        }

        const dashOffset = Math.max(0, total - clamped).toFixed(2);
        const totalStr = total.toFixed(2);

        if (visitedPathRef.current) {
          visitedPathRef.current.setAttribute('stroke-dasharray', totalStr);
          visitedPathRef.current.setAttribute('stroke-dashoffset', dashOffset);
        }

        if (futureCutoutRef.current) {
          futureCutoutRef.current.setAttribute('stroke-dasharray', totalStr);
          futureCutoutRef.current.setAttribute('stroke-dashoffset', dashOffset);
        }

        if (contrailPathRef.current && contrailGradRef.current) {
          contrailPathRef.current.setAttribute('stroke-dasharray', totalStr);
          contrailPathRef.current.setAttribute('stroke-dashoffset', dashOffset);
          contrailGradRef.current.setAttribute(
            'y1',
            (pt.y - CONTRAIL_SPAN).toFixed(2)
          );
          contrailGradRef.current.setAttribute('y2', pt.y.toFixed(2));
        }

        const arcLengths = exactArcLengthsRef.current;
        const activeHover = hoveredIndexRef.current;

        geometry.nodes.forEach((node, idx) => {
          const circleEl = nodeCircleRefs.current[idx];
          if (!circleEl) return;
          const nodeLen = arcLengths[idx] ?? node.approxArcLength;
          const dist = nodeLen - clamped;
          const isHovered = activeHover === idx;

          if (Math.abs(dist) < 8.5) {
            circleEl.style.opacity = '0';
          } else if (dist < 0) {
            circleEl.style.opacity = '1';
            circleEl.setAttribute(
              'fill',
              isHovered ? 'var(--toc-node-hover)' : 'var(--toc-node-visited)'
            );
            circleEl.setAttribute('stroke', 'none');
            circleEl.setAttribute(
              'r',
              String(isHovered ? NODE_RADIUS + 0.55 : NODE_RADIUS)
            );
          } else {
            circleEl.style.opacity = '1';
            circleEl.setAttribute('fill', 'none');
            circleEl.setAttribute(
              'stroke',
              isHovered ? 'var(--toc-node-hover)' : 'var(--toc-node-future)'
            );
            circleEl.setAttribute('stroke-width', isHovered ? '1.8' : '1.5');
            circleEl.setAttribute(
              'r',
              String(isHovered ? NODE_RADIUS + 0.45 : NODE_RADIUS)
            );
          }
        });
      },
      [flightLenSpring, geometry.nodes, prefersReducedMotion, rotateAlongPath]
    );

    // Measure exact arc lengths on geometry mount/change and paint initial frame before browser paint
    React.useLayoutEffect(() => {
      const pathEl = measurePathRef.current;
      if (!pathEl) return;
      const total = pathEl.getTotalLength();
      if (total <= 0) return;

      exactArcLengthsRef.current = geometry.nodes.map((node) =>
        findArcLengthAtY(pathEl, node.y, total)
      );

      if (!hasMountedRef.current) {
        hasMountedRef.current = true;
        const initLen = exactArcLengthsRef.current[activeIndex] ?? 0;
        targetLenMV.jump(initLen);
        flightLenSpring.jump(initLen);
        renderFlightFrame(initLen, unwrappedAngleRef.current);
      } else {
        // Re-sync current frame cleanly if geometry or showContrail toggled
        renderFlightFrame(flightLenSpring.get(), headingSpring.get());
      }
      // Intentionally excludes activeIndex so clicking items never triggers a jump/re-init
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [geometry, showContrail]);

    // Subscribe to Framer Motion springs to update SVG position + aerodynamic nose heading at 60fps
    React.useEffect(() => {
      const updateTangentAndDraw = (len: number) => {
        const pathEl = measurePathRef.current;
        if (rotateAlongPath && pathEl) {
          const total = pathEl.getTotalLength();
          const targetLen = targetLenMV.get();
          const distToTarget = Math.abs(targetLen - len);
          const vel = flightLenSpring.getVelocity();

          if (distToTarget > 3.5 || Math.abs(vel) > 25) {
            // Follow exact path tangent in the direction of motion
            const dir =
              Math.abs(vel) > 10
                ? Math.sign(vel)
                : Math.sign(targetLen - len) || lastDirRef.current;
            const lookAhead = 5;
            const s1 = Math.max(0, Math.min(total, len - dir * lookAhead * 0.4));
            const s2 = Math.max(0, Math.min(total, len + dir * lookAhead));
            const p1 = pathEl.getPointAtLength(s1);
            const p2 = pathEl.getPointAtLength(s2);
            const dx = p2.x - p1.x;
            const dy = p2.y - p1.y;
            if (Math.hypot(dx, dy) > 0.05) {
              const tangentDeg = (Math.atan2(dy, dx) * 180) / Math.PI - 90;
              setSmoothHeading(tangentDeg);
            }
          } else {
            // Persist upward (180 deg) or downward (0 deg) nose orientation at rest
            const restingDeg = lastDirRef.current === -1 ? 180 : 0;
            setSmoothHeading(restingDeg);
          }
        }

        renderFlightFrame(len, headingSpring.get());
      };

      const unsubLen = flightLenSpring.on('change', updateTangentAndDraw);
      const unsubAngle = headingSpring.on('change', (ang) => {
        renderFlightFrame(flightLenSpring.get(), ang);
      });

      return () => {
        unsubLen();
        unsubAngle();
      };
    }, [
      flightLenSpring,
      headingSpring,
      renderFlightFrame,
      rotateAlongPath,
      setSmoothHeading,
      targetLenMV,
    ]);

    // Trigger smooth flight from exact current position whenever activeIndex changes
    React.useEffect(() => {
      const targetLen =
        exactArcLengthsRef.current[activeIndex] ??
        geometry.nodes[activeIndex]?.approxArcLength ??
        0;

      const currentLen = flightLenSpring.get();
      if (Math.abs(targetLen - currentLen) > 1) {
        lastDirRef.current = targetLen < currentLen ? -1 : 1;
      } else if (activeIndex < prevActiveIndexRef.current) {
        lastDirRef.current = -1;
      } else if (activeIndex > prevActiveIndexRef.current) {
        lastDirRef.current = 1;
      }
      prevActiveIndexRef.current = activeIndex;

      if (prefersReducedMotion) {
        targetLenMV.jump(targetLen);
        flightLenSpring.jump(targetLen);
        const restingDeg =
          rotateAlongPath && lastDirRef.current === -1 ? 180 : 0;
        setSmoothHeading(restingDeg, true);
        renderFlightFrame(targetLen, unwrappedAngleRef.current);
        return;
      }

      if (rotateAlongPath) {
        const restingDeg = lastDirRef.current === -1 ? 180 : 0;
        setSmoothHeading(restingDeg);
      } else {
        setSmoothHeading(0);
      }

      targetLenMV.set(targetLen);
    }, [
      activeIndex,
      flightLenSpring,
      geometry.nodes,
      prefersReducedMotion,
      renderFlightFrame,
      rotateAlongPath,
      setSmoothHeading,
      targetLenMV,
    ]);

    // Refresh waypoint hover highlight immediately when parked
    React.useEffect(() => {
      if (hasMountedRef.current) {
        renderFlightFrame(flightLenSpring.get(), headingSpring.get());
      }
    }, [hoveredIndex, flightLenSpring, headingSpring, renderFlightFrame]);

    // Optional scroll-spy when matching heading ids exist in the document
    React.useEffect(() => {
      if (!enableScrollSpy || typeof window === 'undefined') return;
      const elements = safeItems
        .map((item) => document.getElementById(item.id))
        .filter((el): el is HTMLElement => el !== null);
      if (elements.length === 0) return;

      const observer = new IntersectionObserver(
        (entries) => {
          const visible = entries
            .filter((entry) => entry.isIntersecting)
            .sort(
              (a, b) => a.boundingClientRect.top - b.boundingClientRect.top
            );
          if (visible[0]?.target.id) {
            const matched = safeItems.find(
              (item) => item.id === visible[0].target.id
            );
            if (matched) {
              if (activeId === undefined) {
                setInternalActiveId(matched.id);
              }
              onSelect?.(matched.id, matched);
            }
          }
        },
        { rootMargin: '-15% 0px -70% 0px', threshold: 0 }
      );

      elements.forEach((el) => observer.observe(el));
      return () => observer.disconnect();
    }, [enableScrollSpy, safeItems, activeId, onSelect]);

    const handleSelect = React.useCallback(
      (item: TocItem) => {
        if (activeId === undefined) {
          setInternalActiveId(item.id);
        }
        onSelect?.(item.id, item);

        if (enableScrollSpy && typeof document !== 'undefined') {
          const targetEl = document.getElementById(item.id);
          if (targetEl) {
            targetEl.scrollIntoView({
              behavior: prefersReducedMotion ? 'auto' : 'smooth',
              block: 'start',
            });
          }
        }
      },
      [activeId, enableScrollSpy, onSelect, prefersReducedMotion]
    );

    const handleKeyDown = React.useCallback(
      (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
        const count = safeItems.length;
        let nextIndex: number | null = null;

        if (e.key === 'ArrowDown') {
          nextIndex = (index + 1) % count;
        } else if (e.key === 'ArrowUp') {
          nextIndex = (index - 1 + count) % count;
        } else if (e.key === 'Home') {
          nextIndex = 0;
        } else if (e.key === 'End') {
          nextIndex = count - 1;
        }

        if (nextIndex !== null) {
          e.preventDefault();
          buttonRefs.current[nextIndex]?.focus();
          handleSelect(safeItems[nextIndex]);
        }
      },
      [safeItems, handleSelect]
    );

    const pillLayoutId = `toc-active-pill-${uid}`;

    return (
      <nav
        ref={ref}
        data-flight-toc-root=""
        data-theme={theme}
        aria-label={title || 'Table of contents'}
        style={style}
        className={cn(
          'inline-flex w-full max-w-[300px] flex-col font-sans tabular-nums select-none',
          className
        )}
        {...rest}
      >
        <style>{SCOPED_THEME_CSS}</style>

        {showHeader && (
          <div className="mb-3 flex items-center justify-between gap-2 pl-[6px] pr-2">
            <div
              style={{ color: 'var(--toc-header)' }}
              className="flex items-center gap-2.5 text-[14px] font-normal tracking-[-0.01em]"
            >
              <AlignLeft
                className="h-[15px] w-[15px] shrink-0"
                strokeWidth={1.7}
                aria-hidden="true"
              />
              <span>{title}</span>
            </div>

            {showProgress && (
              <div
                aria-hidden="true"
                style={{ color: 'var(--toc-counter)' }}
                className="flex items-center gap-0.5 text-[11px] font-medium tracking-wider tabular-nums"
              >
                <span className="relative inline-flex h-[15px] w-[16px] justify-end overflow-hidden">
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.span
                      key={activeIndex}
                      initial={
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: lastDirRef.current * 8 }
                      }
                      animate={{ opacity: 1, y: 0 }}
                      exit={
                        prefersReducedMotion
                          ? { opacity: 0 }
                          : { opacity: 0, y: lastDirRef.current * -8 }
                      }
                      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                      style={{ color: 'var(--toc-text-active)' }}
                      className="inline-block"
                    >
                      {formatTwoDigit(activeIndex + 1)}
                    </motion.span>
                  </AnimatePresence>
                </span>
                <span>/</span>
                <span>{formatTwoDigit(safeItems.length)}</span>
              </div>
            )}
          </div>
        )}

        <div
          className="relative"
          style={{
            minHeight: geometry.svgHeight,
          }}
        >
          {/* Memoized SVG canvas isolated from activeIndex re-renders (zero 1-frame teleport flash) */}
          <FlightSvgLayer
            geometry={geometry}
            uid={uid}
            showContrail={showContrail}
            measurePathRef={measurePathRef}
            visitedPathRef={visitedPathRef}
            contrailPathRef={contrailPathRef}
            contrailGradRef={contrailGradRef}
            futureCutoutRef={futureCutoutRef}
            planeGroupRef={planeGroupRef}
            planeCutoutRef={planeCutoutRef}
            nodeCircleRefs={nodeCircleRefs}
          />

          {/* Interactive Semantic Heading List */}
          <ul
            role="list"
            className="relative m-0 list-none p-0"
            style={{ paddingTop: TOP_STUB }}
          >
            {safeItems.map((item, idx) => {
              const depth = Math.max(0, Math.min(4, item.depth ?? 0));
              const isActive = item.id === currentActiveId;
              const isHovered = hoveredIndex === idx;
              const paddingLeft = RAIL_BASE_X + depth * INDENT_STEP + 20;

              return (
                <li
                  key={item.id}
                  style={{ height: ROW_PITCH }}
                  className="relative flex items-center"
                >
                  <button
                    ref={(el) => {
                      buttonRefs.current[idx] = el;
                    }}
                    type="button"
                    aria-current={isActive ? 'location' : undefined}
                    onClick={() => handleSelect(item)}
                    onMouseEnter={() => setHoveredIndex(idx)}
                    onMouseLeave={() => setHoveredIndex(null)}
                    onFocus={() => setHoveredIndex(idx)}
                    onBlur={() => setHoveredIndex(null)}
                    onKeyDown={(e) => handleKeyDown(e, idx)}
                    style={{
                      paddingLeft,
                      color: isActive
                        ? 'var(--toc-text-active)'
                        : isHovered
                          ? 'var(--toc-text-hover)'
                          : 'var(--toc-text-inactive)',
                    }}
                    className={cn(
                      'group relative flex h-[34px] w-full cursor-pointer items-center rounded-lg pr-3 text-left text-[15px] leading-snug tracking-[-0.012em] outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-gray-600 focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                      isActive ? 'font-semibold' : 'font-normal'
                    )}
                  >
                    {showActiveHighlight && isActive && (
                      <motion.span
                        layoutId={pillLayoutId}
                        aria-hidden="true"
                        transition={
                          prefersReducedMotion
                            ? { duration: 0 }
                            : {
                                type: 'spring',
                                stiffness: 320,
                                damping: 30,
                              }
                        }
                        style={{
                          left: paddingLeft - 10,
                          backgroundColor: 'var(--toc-row-active-bg)',
                          borderColor: 'var(--toc-row-active-border)',
                        }}
                        className="pointer-events-none absolute inset-y-0 right-0 rounded-lg border"
                      />
                    )}
                    <span className={cn("relative z-10", renderStatus ? "text-sm leading-tight mr-2" : "truncate")}>{item.label}</span>
                    {renderStatus?.(item)}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </nav>
    );
  }
);

FlightPathToc.displayName = 'FlightPathToc';

export {
  FlightPathToc,
  FlightPathToc as component,
  FlightPathToc as Component,
};
export default FlightPathToc;
