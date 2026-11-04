// Draws any number of Tetris boards onto one canvas.
//
// WebGL2 where available: every cell of every board is one instance of a unit
// quad, so a screen full of boards is a single draw call and the block shading
// (bevel, inner gradient, outline) is a fragment shader rather than four
// fillRect calls per cell. One canvas rather than one per board also matters —
// browsers cap WebGL contexts at around 16, and the population field alone
// wants a dozen.
//
// A 2D fallback draws the same picture when WebGL2 is unavailable.

import { CELLS, PIECE_ID } from './pieces.js';

export const PIECE_COLORS = {
  I: '#2ad4de', J: '#4169e1', L: '#ff8c1a', O: '#ffd400',
  S: '#2ecc71', T: '#a855f7', Z: '#ef4444',
};
const COLOR_BY_ID = Object.fromEntries(
  Object.entries(PIECE_COLORS).map(([name, hex]) => [PIECE_ID[name], hex]),
);
const WELL = '#0b0b10';

const KIND_BLOCK = 0;
const KIND_GHOST = 1;
const KIND_WELL = 2;
const KIND_FLAT = 3;

const rgb = (hex) => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
];

const VERT = `#version 300 es
in vec2 aCorner;
in vec4 aRect;
in vec4 aColor;
in vec2 aMeta;
out vec2 vUv;
out vec4 vColor;
out vec2 vMeta;
uniform vec2 uViewport;
void main() {
  vec2 px = aRect.xy + aCorner * aRect.zw;
  vec2 clip = (px / uViewport) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUv = aCorner;
  vColor = aColor;
  vMeta = aMeta;
}`;

// aMeta.x carries the kind; aMeta.y carries the well's row count, used to rule
// the grid without a separate instance per line.
const FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
in vec4 vColor;
in vec2 vMeta;
out vec4 frag;

void main() {
  float kind = vMeta.x;
  vec2 uv = vUv;

  if (kind > 2.5) {
    // A plain rectangle: board frames and highlights.
    frag = vColor;
    return;
  }

  if (kind > 1.5) {
    // The well: flat backdrop with a faint rule every cell.
    float rows = vMeta.y;
    float cols = rows * 0.5;
    vec2 g = fract(vec2(uv.x * cols, uv.y * rows));
    float line = step(0.94, max(g.x, g.y)) * 0.05;
    frag = vec4(vColor.rgb + line, vColor.a);
    return;
  }

  if (kind > 0.5) {
    // Ghost: where the piece will land, drawn as an outline only.
    float edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
    float a = edge < 0.13 ? 0.5 : 0.06;
    frag = vec4(vColor.rgb, a * vColor.a);
    return;
  }

  // A locked or falling block, shaded like an injection-moulded tile: lit from
  // the top left, shadowed bottom right, with a dark seam around it.
  float e = 0.16;
  vec3 col = vColor.rgb;
  col = mix(col, vec3(1.0), step(uv.y, e) * 0.40 + step(uv.x, e) * 0.22);
  col = mix(col, vec3(0.0), step(1.0 - e, uv.y) * 0.36 + step(1.0 - e, uv.x) * 0.22);
  col *= 1.0 - 0.10 * uv.y;
  float seam = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  col = mix(vec3(0.03, 0.03, 0.05), col, smoothstep(0.0, 0.04, seam));
  frag = vec4(col, vColor.a);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`shader: ${log}`);
  }
  return shader;
}

/** Backing-store size that matches the CSS box, capped so huge DPRs stay cheap. */
function sizeCanvas(canvas, cssWidth, cssHeight) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  const w = Math.round(cssWidth * dpr);
  const h = Math.round(cssHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return dpr;
}

/**
 * Flatten a board into instance records.
 * @param {{x:number, y:number, cell:number, state:object, ghost?:boolean,
 *          alpha?:number, frame?:string, grey?:boolean}} board
 */
function* instancesOf(board) {
  const { state, cell } = board;
  const alpha = board.alpha ?? 1;
  // A finished game keeps its shape but loses its colour, the way an arcade
  // machine freezes the board behind GAME OVER.
  const shade = board.grey
    ? (c) => {
      const grey = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
      return [grey * 0.62 + 0.06, grey * 0.6 + 0.06, grey * 0.66 + 0.08];
    }
    : (c) => c;
  const { width, height, board: rows, active, ghostY } = state;
  const originX = board.x;
  const originY = board.y;

  yield {
    rect: [originX, originY, width * cell, height * cell],
    color: [...rgb(WELL), alpha],
    meta: [KIND_WELL, height],
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const id = rows[y][x];
      if (id === 0) continue;
      yield {
        rect: [originX + x * cell, originY + y * cell, cell, cell],
        color: [...shade(rgb(COLOR_BY_ID[id])), alpha],
        meta: [KIND_BLOCK, 0],
      };
    }
  }

  if (!active) return;
  const colour = rgb(PIECE_COLORS[active.name]);
  const offsets = CELLS[active.name][active.rot];

  if (board.ghost !== false && ghostY !== null && ghostY > active.y) {
    for (const [dx, dy] of offsets) {
      const y = ghostY + dy;
      if (y < 0) continue;
      yield {
        rect: [originX + (active.x + dx) * cell, originY + y * cell, cell, cell],
        color: [...colour, alpha],
        meta: [KIND_GHOST, 0],
      };
    }
  }

  for (const [dx, dy] of offsets) {
    const y = active.y + dy;
    if (y < 0) continue;
    yield {
      rect: [originX + (active.x + dx) * cell, originY + y * cell, cell, cell],
      color: [...shade(colour), alpha],
      meta: [KIND_BLOCK, 0],
    };
  }
}

/** Four hairlines around a board, for marking the round's leader. */
function* frameOf(board) {
  if (!board.frame) return;
  const { state, cell } = board;
  const w = state.width * cell;
  const h = state.height * cell;
  const t = Math.max(1, Math.round(cell * 0.14));
  const colour = [...rgb(board.frame), 1];
  const rects = [
    [board.x - t, board.y - t, w + t * 2, t],
    [board.x - t, board.y + h, w + t * 2, t],
    [board.x - t, board.y, t, h],
    [board.x + w, board.y, t, h],
  ];
  for (const rect of rects) yield { rect, color: colour, meta: [KIND_FLAT, 0] };
}

function createGlPainter(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, premultipliedAlpha: false });
  if (!gl) return null;

  let program;
  try {
    program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  } catch {
    return null;
  }

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  const cornerLoc = gl.getAttribLocation(program, 'aCorner');
  gl.enableVertexAttribArray(cornerLoc);
  gl.vertexAttribPointer(cornerLoc, 2, gl.FLOAT, false, 0, 0);

  // One interleaved instance buffer: rect(4) colour(4) meta(2).
  const STRIDE = 10;
  const instanceBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
  for (const [name, size, offset] of [['aRect', 4, 0], ['aColor', 4, 4], ['aMeta', 2, 8]]) {
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE * 4, offset * 4);
    gl.vertexAttribDivisor(loc, 1);
  }

  const viewportLoc = gl.getUniformLocation(program, 'uViewport');
  let data = new Float32Array(STRIDE * 1024);

  return {
    backend: 'webgl2',
    draw(boards, cssWidth, cssHeight) {
      const dpr = sizeCanvas(canvas, cssWidth, cssHeight);

      let count = 0;
      const needed = [];
      for (const board of boards) {
        for (const inst of frameOf(board)) needed.push(inst);
        for (const inst of instancesOf(board)) needed.push(inst);
      }
      if (needed.length * STRIDE > data.length) data = new Float32Array(needed.length * STRIDE * 2);
      for (const inst of needed) {
        const o = count * STRIDE;
        data[o] = inst.rect[0] * dpr;
        data[o + 1] = inst.rect[1] * dpr;
        data[o + 2] = inst.rect[2] * dpr;
        data[o + 3] = inst.rect[3] * dpr;
        data.set(inst.color, o + 4);
        data.set(inst.meta, o + 8);
        count += 1;
      }

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * STRIDE), gl.DYNAMIC_DRAW);
      gl.uniform2f(viewportLoc, canvas.width, canvas.height);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    },
  };
}

function createCanvasPainter(canvas) {
  const ctx = canvas.getContext('2d');
  const css = ([r, g, b], a) => `rgba(${(r * 255) | 0},${(g * 255) | 0},${(b * 255) | 0},${a})`;

  return {
    backend: '2d',
    draw(boards, cssWidth, cssHeight) {
      const dpr = sizeCanvas(canvas, cssWidth, cssHeight);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      for (const board of boards) {
        for (const inst of [...frameOf(board), ...instancesOf(board)]) {
          const [x, y, w, h] = inst.rect;
          const alpha = inst.color[3];
          const kind = inst.meta[0];

          if (kind === KIND_FLAT) {
            ctx.fillStyle = css(inst.color, alpha);
            ctx.fillRect(x, y, w, h);
            continue;
          }

          if (kind === KIND_WELL) {
            // Backdrop plus the same faint rule the shader draws, so the well
            // reads as a grid rather than a void.
            ctx.fillStyle = css(inst.color, alpha);
            ctx.fillRect(x, y, w, h);
            const rows = inst.meta[1];
            const cell = h / rows;
            if (cell >= 4) {
              ctx.strokeStyle = `rgba(236,233,245,${0.05 * alpha})`;
              ctx.lineWidth = 1;
              ctx.beginPath();
              for (let i = 1; i < rows; i++) {
                const ly = Math.round(y + i * cell) + 0.5;
                ctx.moveTo(x, ly);
                ctx.lineTo(x + w, ly);
              }
              for (let i = 1; i < rows / 2; i++) {
                const lx = Math.round(x + i * cell) + 0.5;
                ctx.moveTo(lx, y);
                ctx.lineTo(lx, y + h);
              }
              ctx.stroke();
            }
            continue;
          }

          if (kind === KIND_GHOST) {
            // Outline only, and thin: it must not read as a placed block.
            ctx.strokeStyle = css(inst.color, 0.5 * alpha);
            ctx.lineWidth = Math.max(1, w * 0.1);
            const inset = ctx.lineWidth / 2;
            ctx.strokeRect(x + inset, y + inset, w - ctx.lineWidth, h - ctx.lineWidth);
            continue;
          }

          // A block, shaded to match the shader: lit top left, shadowed bottom
          // right, with a dark seam so neighbours stay distinct.
          const e = Math.max(1, w * 0.16);
          ctx.fillStyle = css(inst.color, alpha);
          ctx.fillRect(x, y, w, h);
          ctx.fillStyle = `rgba(255,255,255,${0.4 * alpha})`;
          ctx.fillRect(x, y, w, e);
          ctx.fillStyle = `rgba(255,255,255,${0.22 * alpha})`;
          ctx.fillRect(x, y, e, h);
          ctx.fillStyle = `rgba(0,0,0,${0.36 * alpha})`;
          ctx.fillRect(x, y + h - e, w, e);
          ctx.fillStyle = `rgba(0,0,0,${0.22 * alpha})`;
          ctx.fillRect(x + w - e, y, e, h);
          if (w >= 6) {
            ctx.strokeStyle = `rgba(8,8,13,${0.9 * alpha})`;
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
          }
        }
      }
    },
  };
}

/** WebGL2 when the browser allows it, the 2D canvas otherwise. */
export function createPainter(canvas) {
  return createGlPainter(canvas) ?? createCanvasPainter(canvas);
}

/** Pixel size of a board, so a canvas is never smaller than what it must show. */
export const boardSize = (state, cell) => ({ width: state.width * cell, height: state.height * cell });
