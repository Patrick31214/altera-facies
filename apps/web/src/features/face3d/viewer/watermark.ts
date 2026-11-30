/**
 * Burns the mandatory "simulação ilustrativa" mark into an exported image (law 18): a band along the bottom and
 * a diagonal repetition across the picture, so a crop cannot remove it.
 */
export function burnWatermark(ctx: CanvasRenderingContext2D, width: number, height: number, text: string) {
  const unit = Math.max(1, Math.min(width, height) / 600);
  ctx.save();
  // Diagonal tiles.
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-Math.PI / 7);
  ctx.font = `600 ${Math.round(22 * unit)}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = 'rgba(236, 233, 243, 0.16)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const stepX = ctx.measureText(text).width + 90 * unit;
  const stepY = 120 * unit;
  const span = Math.hypot(width, height);
  for (let y = -span / 2; y <= span / 2; y += stepY) {
    const shift = (Math.round(y / stepY) % 2) * (stepX / 2);
    for (let x = -span / 2; x <= span / 2; x += stepX) ctx.fillText(text, x + shift, y);
  }
  ctx.restore();
  // Bottom band.
  ctx.save();
  const bandHeight = Math.round(34 * unit);
  ctx.fillStyle = 'rgba(10, 11, 15, 0.72)';
  ctx.fillRect(0, height - bandHeight, width, bandHeight);
  ctx.font = `600 ${Math.round(15 * unit)}px Inter, system-ui, sans-serif`;
  ctx.fillStyle = '#ECE9F3';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text.toUpperCase(), width / 2, height - bandHeight / 2);
  ctx.restore();
}
