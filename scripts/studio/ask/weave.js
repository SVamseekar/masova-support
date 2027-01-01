// Orthographic projection of a ribbon wrapped around a torus knot.
const canvas = document.querySelector("canvas");
const ctx = canvas.getContext("2d");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const { cos, sin, PI } = Math;
const paths = [];
for (let i = 0; i < 112; i++) {
  const s = i / 111 - 0.5,
    curve = [];
  for (let j = 0; j <= 300; j++) {
    const a = (j * PI) / 150;
    const r = 1 + 0.38 * cos(3 * a + 0.65) + s * 0.45;
    const x = r * cos(2 * a) - 0.12 * sin(a) + s * 0.21 * cos(4 * a);
    const y = r * sin(2 * a) + s * 0.7 * cos(3 * a);
    const z = 0.63 * sin(3 * a + 0.65) + s * 0.54;
    curve.push([x, y, z]);
  }
  paths.push(curve);
}
const ink = ctx.createLinearGradient(150, 120, 790, 390);
ink.addColorStop(0, "#191875");
ink.addColorStop(0.36, "#3042ef");
ink.addColorStop(0.7, "#1366f6");
ink.addColorStop(1, "#06185e");
let frame,
  yaw = 0,
  pitch = 0,
  tx = 0,
  ty = 0;
function draw() {
  ctx.clearRect(0, 0, 960, 520);
  ctx.lineWidth = 1.45;
  ctx.strokeStyle = ink;
  ctx.globalAlpha = 0.71;
  const c = cos(0.72 + pitch),
    s = sin(0.72 + pitch),
    cy = cos(yaw - 0.1),
    sy = sin(yaw - 0.1);
  paths.forEach((curve) => {
    ctx.beginPath();
    for (const [x, y, z] of curve) {
      const u = x * cy + z * sy,
        w = z * cy - x * sy;
      ctx.lineTo(470 + u * 254, 252 + (y * c - w * s) * 155);
    }
    ctx.stroke();
  });
}
function move() {
  frame = 0;
  yaw += (tx - yaw) * 0.085;
  pitch += (ty - pitch) * 0.085;
  draw();
  if (Math.abs(yaw - tx) + Math.abs(pitch - ty) > 0.001)
    frame = requestAnimationFrame(move);
}
function aim(x, y) {
  if (motion.matches || !canvas.offsetWidth) return;
  tx = x;
  ty = y;
  if (!frame) frame = requestAnimationFrame(move);
}
canvas.onpointermove = (e) =>
  aim(
    (e.offsetX / canvas.clientWidth - 0.5) * 0.85,
    (e.offsetY / canvas.clientHeight - 0.5) * 0.7
  );
canvas.onpointerleave = () => aim(0, 0);
motion.onchange = () => {
  cancelAnimationFrame(frame);
  frame = yaw = pitch = 0;
  draw();
};
draw();
if (!motion.matches) {
  yaw = -0.32;
  pitch = 0.2;
  move();
}
