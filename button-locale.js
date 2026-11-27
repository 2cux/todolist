// The button captures the shared lettering function when its script loads.
// Localize its impact word, then give other Sakuga components the original function.
(() => {
  "use strict";

  const fx = window.SakugaFX;
  if (!fx) return;
  const original = fx.sfx;
  const word = "咚！";
  function buttonLettering(name, x, y, options) {
    if (name !== "don") return original(name, x, y, options);
    if (fx.calm) return;

    const { size, rot, life } = options;
    const style = getComputedStyle(document.documentElement);
    const font = "700 96px " + style.fontFamily;
    const ink = style.color;
    const paper = style.getPropertyValue("--paper").trim();
    const spring = new fx.Spring(0.2, 520, 17);
    spring.to = 1;
    let width;
    const mark = fx.persist((_, age, dt) => {
      if (fx.calm || age >= life) {
        mark.dead = true;
        return;
      }
      const ctx = fx.g;
      ctx.font = font;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      width ??= ctx.measureText(word).width;
      const exit = Math.max(0, (age / life - 0.86) / 0.14);
      const scale = size / width * spring.step(dt) * (1 - exit ** 3);
      ctx.translate(x + Math.sin(age * 31) * 0.8, y + Math.cos(age * 27) * 0.8);
      ctx.rotate(rot + Math.sin(age * 6) * 0.03);
      ctx.scale(scale, scale);
      ctx.lineJoin = "round";
      ctx.lineWidth = 8;
      ctx.strokeStyle = paper;
      ctx.fillStyle = ink;
      ctx.strokeText(word, 0, 0);
      ctx.fillText(word, 0, 0);
    });
  }
  fx.sfx = buttonLettering;
  customElements.whenDefined("sakuga-button").then(() => {
    if (fx.sfx === buttonLettering) fx.sfx = original;
  });
})();
