// WebGL renderer for the 3D well: one instanced cube per filled cell, lit so
// that the three visible faces of every cube read differently, which is what
// makes a stack of cubes legible as a solid rather than a silhouette.
//
// The camera orbits slowly. A fixed viewpoint hides whatever is behind the
// front wall, and in a 5x5 well that is most of it.

const VERT = `#version 300 es
in vec3 aCorner;
in vec3 aNormal;
in vec3 aOffset;
in vec4 aColor;
out vec3 vNormal;
out vec4 vColor;
out vec3 vLocal;
uniform mat4 uViewProjection;
void main() {
  vec3 world = aOffset + aCorner;
  gl_Position = uViewProjection * vec4(world, 1.0);
  vNormal = aNormal;
  vColor = aColor;
  vLocal = aCorner;
}`;

const FRAG = `#version 300 es
precision mediump float;
in vec3 vNormal;
in vec4 vColor;
in vec3 vLocal;
out vec4 frag;
void main() {
  // Three fixed lights, one per axis, so each face of a cube is a different
  // shade and the edges of the stack stay visible without an outline pass.
  float lit = 0.62
    + 0.40 * max(dot(vNormal, normalize(vec3(0.4, -1.0, 0.25))), 0.0)
    + 0.26 * max(dot(vNormal, normalize(vec3(-0.7, -0.2, 0.6))), 0.0);
  vec3 col = vColor.rgb * lit;

  // Bevel each face like the 2D blocks: within the face, light the two edges
  // nearest the light and darken the opposite two, then cut a dark seam at
  // the cube boundary so a wall of cubes does not read as one slab.
  vec3 d = abs(vLocal - 0.5);
  float edge = max(max(d.x, d.y), d.z);

  // Distance to the face border, measured across the two axes that are not
  // this face's normal.
  vec3 keep = 1.0 - abs(vNormal);
  vec3 toBorder = (0.5 - d) * keep + abs(vNormal);
  float border = min(min(toBorder.x, toBorder.y), toBorder.z);

  // Which side of the face is lit: the up-ish and left-ish edges.
  vec3 bright = step(vLocal, vec3(0.16)) * keep;
  vec3 dark = step(vec3(0.84), vLocal) * keep;
  float up = max(bright.z, bright.x);
  float down = max(dark.z, dark.x);
  col = mix(col, col + vec3(0.34), up * 0.55);
  col = mix(col, col * 0.55, down * 0.5);

  col = mix(vec3(0.04, 0.04, 0.06), col, smoothstep(0.0, 0.055, border));
  col = mix(col, col * 0.4, smoothstep(0.46, 0.5, edge));

  frag = vec4(col, vColor.a);
}`;

const LINE_VERT = `#version 300 es
in vec3 aPoint;
uniform mat4 uViewProjection;
void main() { gl_Position = uViewProjection * vec4(aPoint, 1.0); }`;

const LINE_FRAG = `#version 300 es
precision mediump float;
out vec4 frag;
uniform vec4 uColor;
void main() { frag = uColor; }`;

// ------------------------------------------------------------------ matrices

const multiply = (a, b) => {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = sum;
    }
  }
  return out;
};

function perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

function lookAt(eye, target, up) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const norm = (v) => {
    const l = Math.hypot(...v) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  const z = norm(sub(eye, target));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

// ------------------------------------------------------------------- geometry

/** A unit cube as 36 vertices with per-face normals. */
function cubeGeometry() {
  const faces = [
    { n: [0, 0, -1], v: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 0, 0], [1, 1, 0], [0, 1, 0]] },
    { n: [0, 0, 1], v: [[0, 0, 1], [1, 1, 1], [1, 0, 1], [0, 0, 1], [0, 1, 1], [1, 1, 1]] },
    { n: [0, -1, 0], v: [[0, 0, 0], [1, 0, 1], [1, 0, 0], [0, 0, 0], [0, 0, 1], [1, 0, 1]] },
    { n: [0, 1, 0], v: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 0], [1, 1, 1], [0, 1, 1]] },
    { n: [-1, 0, 0], v: [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 0], [0, 1, 1], [0, 0, 1]] },
    { n: [1, 0, 0], v: [[1, 0, 0], [1, 1, 1], [1, 1, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1]] },
  ];
  const data = [];
  for (const { n, v } of faces) for (const p of v) data.push(...p, ...n);
  return new Float32Array(data);
}

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? 'shader failed');
  }
  return shader;
}

function link(gl, vert, frag) {
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vert));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'link failed');
  return program;
}

const rgb = (hex) => [
  parseInt(hex.slice(1, 3), 16) / 255,
  parseInt(hex.slice(3, 5), 16) / 255,
  parseInt(hex.slice(5, 7), 16) / 255,
];

/**
 * @returns a painter, or null when WebGL2 is unavailable — the 3D view needs
 *          it, and the page says so rather than showing an empty canvas.
 */
export function createWellPainter(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: true });
  if (!gl) return null;

  let cubes;
  let lines;
  try {
    cubes = link(gl, VERT, FRAG);
    lines = link(gl, LINE_VERT, LINE_FRAG);
  } catch {
    return null;
  }

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const geometry = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
  gl.bufferData(gl.ARRAY_BUFFER, cubeGeometry(), gl.STATIC_DRAW);
  const cornerLoc = gl.getAttribLocation(cubes, 'aCorner');
  const normalLoc = gl.getAttribLocation(cubes, 'aNormal');
  gl.enableVertexAttribArray(cornerLoc);
  gl.vertexAttribPointer(cornerLoc, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(normalLoc);
  gl.vertexAttribPointer(normalLoc, 3, gl.FLOAT, false, 24, 12);

  const instances = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, instances);
  const offsetLoc = gl.getAttribLocation(cubes, 'aOffset');
  const colorLoc = gl.getAttribLocation(cubes, 'aColor');
  gl.enableVertexAttribArray(offsetLoc);
  gl.vertexAttribPointer(offsetLoc, 3, gl.FLOAT, false, 28, 0);
  gl.vertexAttribDivisor(offsetLoc, 1);
  gl.enableVertexAttribArray(colorLoc);
  gl.vertexAttribPointer(colorLoc, 4, gl.FLOAT, false, 28, 12);
  gl.vertexAttribDivisor(colorLoc, 1);

  const lineVao = gl.createVertexArray();
  gl.bindVertexArray(lineVao);
  const lineBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
  const pointLoc = gl.getAttribLocation(lines, 'aPoint');
  gl.enableVertexAttribArray(pointLoc);
  gl.vertexAttribPointer(pointLoc, 3, gl.FLOAT, false, 0, 0);

  let data = new Float32Array(28 * 256);
  // The well's wireframe only changes if the well changes shape, so it is
  // built once rather than rebuilt and re-uploaded every frame.
  let edgeCache = { key: '', count: 0 };

  function uploadEdges(width, depth, height) {
    const key = `${width}x${depth}x${height}`;
    if (edgeCache.key === key) return edgeCache.count;
    const edges = [];
    for (let x = 0; x <= width; x++) edges.push(x, 0, height, x, depth, height);
    for (let y = 0; y <= depth; y++) edges.push(0, y, height, width, y, height);
    for (const [cx, cy] of [[0, 0], [width, 0], [0, depth], [width, depth]]) {
      edges.push(cx, cy, 0, cx, cy, height);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(edges), gl.STATIC_DRAW);
    edgeCache = { key, count: edges.length / 3 };
    return edgeCache.count;
  }

  /** Size the canvas once per frame, whatever is drawn into it. */
  function resize(cssWidth, cssHeight) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    const w = Math.round(cssWidth * dpr);
    const h = Math.round(cssHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return dpr;
  }

  function drawOne(state, view, port) {
      const { width, depth, height } = state;
      // Look down into the well at a steep angle, the way Blockout does:
      // from the side you see a silhouette, and the whole point is the floor.
      const centre = [width / 2, depth / 2, height * 0.62];
      const radius = Math.max(width, depth) * (view.distance ?? 1.95);
      const elevation = view.elevation ?? 0.62;
      const eye = [
        centre[0] + Math.cos(view.angle) * radius,
        centre[1] + Math.sin(view.angle) * radius,
        centre[2] - height * elevation * 1.85,
      ];
      // z grows downwards in the game, so "up" for the camera is -z.
      const viewProjection = multiply(
        perspective(Math.PI / 4, port.w / port.h, 0.1, 200),
        lookAt(eye, centre, [0, 0, -1]),
      );

      gl.viewport(port.x, port.y, port.w, port.h);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(port.x, port.y, port.w, port.h);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      // The well: floor grid and four vertical corner posts, so the empty
      // space still has a shape.
      gl.useProgram(lines);
      gl.bindVertexArray(lineVao);
      const edgeCount = uploadEdges(width, depth, height);
      gl.uniformMatrix4fv(gl.getUniformLocation(lines, 'uViewProjection'), false, viewProjection);
      gl.uniform4f(gl.getUniformLocation(lines, 'uColor'), 0.62, 0.58, 0.78, 0.34);
      gl.drawArrays(gl.LINES, 0, edgeCount);

      // Cubes: the settled stack, the ghost, then the falling piece.
      const records = [];
      const filled = (x, y, z) => (
        x >= 0 && x < width && y >= 0 && y < depth && z >= 0 && z < height
        && state.cells[(z * depth + y) * width + x] !== 0
      );
      for (let z = 0; z < height; z++) {
        for (let y = 0; y < depth; y++) {
          for (let x = 0; x < width; x++) {
            const id = state.cells[(z * depth + y) * width + x];
            if (id === 0) continue;
            // A cube walled in on all six sides can never be seen, and a full
            // well is mostly interior. Anything outside the well counts as
            // open, so the outer shell is always drawn.
            if (filled(x - 1, y, z) && filled(x + 1, y, z)
              && filled(x, y - 1, z) && filled(x, y + 1, z)
              && filled(x, y, z - 1) && filled(x, y, z + 1)) continue;
            records.push({ at: [x, y, z], color: [...rgb(view.colorOf(id)), 1] });
          }
        }
      }
      if (state.active) {
        const colour = rgb(view.colorOf(state.active.pieceId));
        if (state.ghostZ !== null && state.ghostZ > state.active.z) {
          const drop = state.ghostZ - state.active.z;
          for (const [x, y, z] of state.active.cells) records.push({ at: [x, y, z + drop], color: [...colour, 0.2] });
        }
        for (const [x, y, z] of state.active.cells) records.push({ at: [x, y, z], color: [...colour, 1] });
      }

      if (records.length * 28 > data.length) data = new Float32Array(records.length * 28 * 2);
      records.forEach((r, i) => {
        const o = i * 7;
        data[o] = r.at[0];
        data[o + 1] = r.at[1];
        data[o + 2] = r.at[2];
        data.set(r.color, o + 3);
      });

      gl.useProgram(cubes);
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, instances);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, records.length * 7), gl.DYNAMIC_DRAW);
      gl.uniformMatrix4fv(gl.getUniformLocation(cubes, 'uViewProjection'), false, viewProjection);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, records.length);
  }

  return {
    /** One well filling the canvas. */
    draw(state, view) {
      const dpr = resize(view.cssWidth, view.cssHeight);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      drawOne(state, view, { x: 0, y: 0, w: Math.round(view.cssWidth * dpr), h: Math.round(view.cssHeight * dpr) });
      gl.disable(gl.SCISSOR_TEST);
    },

    /**
     * Several wells side by side in one context. Four separate WebGL
     * contexts cost 33ms a frame on their own — more than the agent — so the
     * small wells share one canvas and one context, split by viewport.
     */
    drawRow(states, view) {
      const dpr = resize(view.cssWidth, view.cssHeight);
      const total = Math.round(view.cssWidth * dpr);
      const height = Math.round(view.cssHeight * dpr);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const gap = Math.round((view.gap ?? 12) * dpr);
      const each = Math.floor((total - gap * (states.length - 1)) / states.length);
      states.forEach((entry, i) => {
        // Each well may carry its own camera, so they can be turned around
        // independently of one another.
        drawOne(entry.state, {
          ...view,
          colorOf: entry.colorOf ?? view.colorOf,
          angle: entry.angle ?? view.angle,
          elevation: entry.elevation ?? view.elevation,
          distance: entry.distance ?? view.distance,
        }, { x: i * (each + gap), y: 0, w: each, h: height });
      });
      gl.disable(gl.SCISSOR_TEST);
    },
  };
}
