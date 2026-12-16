import { useEffect, useRef, useState } from "react";
import { NeuralOrb } from "../lib/orb/orb";
import { DONE_MS, OrbParams, resolveOrbState, type OrbPhase, type OrbState } from "../lib/orb/params";

/**
 * O orbe de identidade do ZAHREL.
 *
 * Desenha com WebGL2 quando dá; sem WebGL2 (ou com render target float
 * indisponível) vira uma esfera em CSS — nunca uma tela vazia. O movimento
 * respeita `prefers-reduced-motion`: nesse caso só desenha na troca de fase.
 *
 * São 96 mil grãos, como no renderer original, porque o custo é de
 * preenchimento (a área da esfera), não de vértices: medido aqui, 36 mil e 96
 * mil dão o mesmo ~0,5 ms por quadro a 368². Menos grãos só engrossa o grão da
 * nuvem, sem ganho de desempenho.
 */
export function Orb({ phase, grains = 96000 }: { phase: OrbPhase; grains?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  const phaseRef = useRef(phase);
  const dirty = useRef(0);

  phaseRef.current = phase;

  useEffect(() => {
    dirty.current += 1;
  }, [phase]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const orb = NeuralOrb.create(canvas, grains);
    if (!orb) {
      setFallback(true);
      return;
    }

    const params = new OrbParams();
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let raf = 0;
    let last = performance.now();
    let t = 0;
    let stateAge = 0;
    let lastState: OrbState | "" = "";
    let seenDirty = -1;
    let prevPhase: OrbPhase = phaseRef.current;

    // batidas isoladas: erro pisca, e a chegada da resposta dá um clarão
    let wakeAt = -Infinity;
    let doneAt = -Infinity;
    let errorAt = -Infinity;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const px = Math.max(1, Math.round(rect.width * dpr));
      if (canvas.width !== px || canvas.height !== px) {
        canvas.width = px;
        canvas.height = px;
      }
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);

      // aba oculta ou movimento reduzido sem troca de fase: nenhum desenho
      if (document.hidden) return;
      if (reduce && dirty.current === seenDirty) return;
      seenDirty = dirty.current;

      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;

      const phaseNow = phaseRef.current;
      if (phaseNow !== prevPhase) {
        if (phaseNow === "error") errorAt = now;
        if ((prevPhase === "thinking" || prevPhase === "speaking") && phaseNow === "idle") doneAt = now;
        prevPhase = phaseNow;
      }

      const state = resolveOrbState({
        phase: phaseNow,
        effort: "normal",
        tools: 0,
        wakeAt,
        doneAt,
        errorAt,
        now,
      });

      t += dt;
      if (reduce) {
        // sem movimento contínuo: convergir direto no alvo (o passo é limitado a
        // 0,25 s) e desenhar este único quadro da fase
        for (let i = 0; i < 12; i++) params.step(state, 0.25);
      } else {
        params.step(state, dt);
      }

      if (state !== lastState) {
        stateAge = 0;
        lastState = state;
      } else {
        stateAge += dt;
      }

      // sem voz real, a amplitude acompanha a chegada de tokens
      const amp = phaseNow === "speaking" ? 0.28 + 0.14 * Math.sin(t * 6.2) : 0;

      orb.render({
        t,
        dt,
        params: params.v,
        stateAge,
        amp,
        listen: 0,
        sinceWake: Infinity,
        sinceDone: now - doneAt < DONE_MS * 4 ? (now - doneAt) / 1000 : Infinity,
      });
    };

    raf = requestAnimationFrame(frame);

    const onVisibility = () => {
      last = performance.now();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      orb.dispose();
    };
  }, [grains]);

  return (
    <div className="orb" aria-hidden="true" data-phase={phase}>
      {fallback ? (
        <div className="orb-fallback" data-state={phase} />
      ) : (
        <canvas ref={canvasRef} width={190} height={190} />
      )}
    </div>
  );
}
