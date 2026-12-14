import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Room = ApiResponse<typeof api, "getRoom">["room"];
type CardT = { r: string; s: string };
type Variant = "paulista" | "mineiro";
type Mode = "1v1" | "2v2";
type Difficulty = "facil" | "medio" | "dificil";

const SUIT_SYMBOL: Record<string, string> = { o: "♦", e: "♠", c: "♥", p: "♣" };
const SUIT_NAME: Record<string, string> = {
  o: "ouros",
  e: "espadas",
  c: "copas",
  p: "paus",
};
const MANILHA_NAME: Record<string, string> = {
  p: "ZAP",
  c: "COPAS",
  e: "ESPADILHA",
  o: "PICA-FUMO",
};
const TAUNTS = ["passa logo 😂", "confia!", "tô monstro", "corre que dá tempo", "kkkkk", "foi mal parceiro", "desce aí!", "👀"];

function isManilhaClient(room: Room, card: CardT): boolean {
  if (room.variant === "mineiro") {
    return (
      (card.r === "4" && card.s === "p") ||
      (card.r === "7" && card.s === "c") ||
      (card.r === "A" && card.s === "e") ||
      (card.r === "7" && card.s === "o")
    );
  }
  return card.r === room.manilhaRank;
}

const RANKS = ["4", "5", "6", "7", "Q", "J", "K", "A", "2", "3"];
function strengthClient(room: Room, card: CardT): number {
  if (isManilhaClient(room, card)) {
    if (room.variant === "mineiro") {
      if (card.r === "4") return 103;
      if (card.r === "7" && card.s === "c") return 102;
      if (card.r === "A") return 101;
      return 100;
    }
    return 100 + ["o", "e", "c", "p"].indexOf(card.s);
  }
  return RANKS.indexOf(card.r);
}

// ------------------------------------------------------------ identity

function getPlayerKey(): string {
  let key = localStorage.getItem("truco_player_key");
  if (!key) {
    key =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `p-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem("truco_player_key", key);
  }
  return key;
}

// ------------------------------------------------------------ sound synth

let audioCtx: AudioContext | null = null;
function ac(): AudioContext | null {
  try {
    if (!audioCtx) audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}
function tone(freq: number, dur: number, type: OscillatorType, gain = 0.12, when = 0) {
  const ctx = ac();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  const t = ctx.currentTime + when;
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + dur);
}
function slap() {
  const ctx = ac();
  if (!ctx) return;
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 0.09, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++)
    data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = 900;
  const g = ctx.createGain();
  g.gain.value = 0.5;
  src.connect(filter).connect(g).connect(ctx.destination);
  src.start();
  tone(140, 0.08, "sine", 0.18);
}
const sfx = {
  card: () => slap(),
  shout: () => {
    tone(392, 0.16, "square", 0.07);
    tone(523, 0.2, "square", 0.07, 0.09);
    tone(659, 0.28, "square", 0.08, 0.18);
  },
  run: () => {
    tone(330, 0.18, "triangle", 0.1);
    tone(220, 0.3, "triangle", 0.1, 0.14);
  },
  win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, "triangle", 0.12, i * 0.12)),
  turn: () => tone(880, 0.12, "sine", 0.08),
  deal: () => {
    slap();
    setTimeout(slap, 140);
    setTimeout(slap, 280);
  },
};

// ------------------------------------------------------------ cards

function CardFace({
  card,
  room,
  className = "",
  style,
}: {
  card: CardT;
  room: Room;
  className?: string;
  style?: React.CSSProperties;
}) {
  const red = card.s === "o" || card.s === "c";
  const manilha = isManilhaClient(room, card);
  return (
    <div
      className={`pcard ${red ? "red" : ""} ${manilha ? "manilha" : ""} relative aspect-[5/7] ${className}`}
      style={style}
      aria-label={`${card.r} de ${SUIT_NAME[card.s] ?? card.s}${manilha ? ", manilha" : ""}`}
    >
      <div className="absolute left-[7%] top-[4%] text-center font-display leading-none">
        <div className="text-[clamp(13px,3.4vw,20px)]">{card.r}</div>
        <div className="text-[clamp(11px,3vw,17px)]">{SUIT_SYMBOL[card.s]}</div>
      </div>
      <div className="absolute inset-0 flex items-center justify-center text-[clamp(26px,7vw,44px)] leading-none">
        {SUIT_SYMBOL[card.s]}
      </div>
      <div className="absolute bottom-[4%] right-[7%] rotate-180 text-center font-display leading-none">
        <div className="text-[clamp(13px,3.4vw,20px)]">{card.r}</div>
        <div className="text-[clamp(11px,3vw,17px)]">{SUIT_SYMBOL[card.s]}</div>
      </div>
      {manilha && (
        <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[var(--accent)] px-1.5 py-px text-[9px] font-extrabold tracking-wide text-[var(--on-accent)] shadow">
          {MANILHA_NAME[card.s]}
        </div>
      )}
    </div>
  );
}

function CardBack({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <div className={`pcard-back aspect-[5/7] ${className}`} style={style} aria-label="carta virada" />;
}

// ------------------------------------------------------------ app

export function App() {
  const playerKey = useMemo(getPlayerKey, []);
  const [screen, setScreen] = useState<{ kind: "home" } | { kind: "room"; code: string }>({
    kind: "home",
  });
  const [name, setName] = useState(() => localStorage.getItem("truco_name") ?? "");
  const [sound, setSound] = useState(() => localStorage.getItem("truco_sound") !== "off");

  useEffect(() => {
    localStorage.setItem("truco_sound", sound ? "on" : "off");
  }, [sound]);

  return (
    <div className="min-h-screen">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {screen.kind === "home" ? (
        <Home
          playerKey={playerKey}
          name={name}
          setName={(n) => {
            setName(n);
            localStorage.setItem("truco_name", n);
          }}
          sound={sound}
          setSound={setSound}
          enterRoom={(code) => setScreen({ kind: "room", code })}
        />
      ) : (
        <Table
          code={screen.code}
          playerKey={playerKey}
          sound={sound}
          setSound={setSound}
          exit={() => setScreen({ kind: "home" })}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------ home

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div>
      <div className="mb-1.5 text-xs font-bold uppercase tracking-wider text-[var(--dim)]">{label}</div>
      <div className="flex overflow-hidden rounded-xl border border-[var(--border)] bg-black/30" role="group" aria-label={label}>
        {options.map((opt) => (
          <button
            key={opt.value}
            type="button"
            aria-pressed={value === opt.value}
            onClick={() => onChange(opt.value)}
            className={`flex-1 px-2 py-2.5 text-sm font-bold transition-colors ${
              value === opt.value
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "text-[var(--text)] hover:bg-white/5"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Home({
  playerKey,
  name,
  setName,
  sound,
  setSound,
  enterRoom,
}: {
  playerKey: string;
  name: string;
  setName: (n: string) => void;
  sound: boolean;
  setSound: (s: boolean) => void;
  enterRoom: (code: string) => void;
}) {
  const [variant, setVariant] = useState<Variant>(
    () => (localStorage.getItem("truco_variant") as Variant) || "paulista",
  );
  const [mode, setMode] = useState<Mode>("2v2");
  const [difficulty, setDifficulty] = useState<Difficulty>("medio");
  const [fillBots, setFillBots] = useState(true);
  const [isPublic, setIsPublic] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [error, setError] = useState("");
  const [showRules, setShowRules] = useState(false);

  const stats = useQuery({
    queryKey: ["stats", playerKey],
    queryFn: () => api.getStats({ playerKey }),
  });
  const publicRooms = useQuery({
    queryKey: ["publicRooms"],
    queryFn: () => api.listPublicRooms({}),
    refetchInterval: 6000,
  });

  const myName = name.trim() || "Jogador";

  const create = useMutation({
    mutationFn: (quickStart: boolean) =>
      api.createRoom({
        name: myName,
        playerKey,
        variant,
        mode,
        difficulty,
        fillBots,
        isPublic,
        quickStart,
      }),
    onSuccess: (data) => enterRoom(data.code),
    onError: (e) => setError(e instanceof Error ? e.message : "Erro ao criar a sala."),
  });

  const join = useMutation({
    mutationFn: (code: string) =>
      api.joinRoom({ code: code.trim().toUpperCase(), name: myName, playerKey }),
    onSuccess: (_data, code) => enterRoom(code.trim().toUpperCase()),
    onError: (e) => setError(e instanceof Error ? e.message : "Não consegui entrar."),
  });

  const s = stats.data?.stats;
  const totalWins = s ? s.winsBots + s.winsMixed + s.winsPvp : 0;
  const winRate = s && s.games > 0 ? Math.round((totalWins / s.games) * 100) : 0;

  return (
    <main className="mx-auto w-full max-w-2xl px-4 pb-10">
      {/* hero */}
      <section className="felt-table relative mt-4 overflow-hidden rounded-[2rem] px-5 pb-6 pt-7 text-center">
        <div className="pointer-events-none absolute -left-3 top-4 rotate-[-14deg] opacity-90">
          <div className="pcard manilha relative aspect-[5/7] w-14 text-black">
            <div className="absolute inset-0 flex flex-col items-center justify-center font-display">
              <span className="text-xl leading-none">4</span>
              <span className="text-2xl leading-none">♣</span>
            </div>
          </div>
        </div>
        <div className="pointer-events-none absolute -right-3 top-6 rotate-[13deg] opacity-90">
          <div className="pcard red relative aspect-[5/7] w-14">
            <div className="absolute inset-0 flex flex-col items-center justify-center font-display">
              <span className="text-xl leading-none">7</span>
              <span className="text-2xl leading-none">♥</span>
            </div>
          </div>
        </div>
        <p className="text-xs font-extrabold uppercase tracking-[0.3em] text-[var(--accent)]">
          Paulista · Mineiro
        </p>
        <h1 className="font-display mt-1 text-6xl text-[var(--text)] drop-shadow-[0_4px_0_rgba(0,0,0,0.45)] sm:text-7xl">
          TRUCO<span className="text-[var(--red)]">!</span>
        </h1>
        <p className="mx-auto mt-2 max-w-sm text-sm text-[var(--dim)]">
          Mesa de bar no seu bolso: grita truco contra os bots, monta mesa mista
          ou chama a galera com código da sala.
        </p>
        <div className="mt-4 flex items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setShowRules(true)}
            className="rounded-full border border-[var(--border)] bg-black/35 px-4 py-2 text-sm font-bold"
          >
            📖 Regras
          </button>
          <button
            type="button"
            onClick={() => setSound(!sound)}
            aria-pressed={sound}
            className="rounded-full border border-[var(--border)] bg-black/35 px-4 py-2 text-sm font-bold"
          >
            {sound ? "🔊 Som ligado" : "🔇 Mudo"}
          </button>
        </div>
      </section>

      {/* config */}
      <section className="mt-5 space-y-4 rounded-3xl border border-[var(--border)] bg-[var(--surface)]/80 p-4">
        <div>
          <label htmlFor="player-name" className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-[var(--dim)]">
            Seu nome na mesa
          </label>
          <input
            {...FIELDS.createRoom.name}
            id="player-name"
            value={name}
            onChange={(e) => setName(e.target.value.slice(0, 24))}
            placeholder="Ex.: Victor"
            className="w-full rounded-xl border border-[var(--border)] bg-black/30 px-3 py-2.5 text-base font-semibold outline-none focus:border-[var(--accent)]"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Segmented
            label="Modalidade"
            value={variant}
            options={[
              { value: "paulista", label: "Paulista (vira)" },
              { value: "mineiro", label: "Mineiro (fixas)" },
            ]}
            onChange={(v) => {
              setVariant(v);
              localStorage.setItem("truco_variant", v);
            }}
          />
          <Segmented
            label="Formato"
            value={mode}
            options={[
              { value: "1v1", label: "1 × 1 Mano a mano" },
              { value: "2v2", label: "2 × 2 Duplas" },
            ]}
            onChange={setMode}
          />
        </div>
        <Segmented
          label="Nível dos bots"
          value={difficulty}
          options={[
            { value: "facil", label: "Fácil" },
            { value: "medio", label: "Médio" },
            { value: "dificil", label: "Difícil 😈" },
          ]}
          onChange={setDifficulty}
        />

        <button
          type="button"
          disabled={create.isPending}
          onClick={() => {
            setError("");
            create.mutate(true);
          }}
          className="font-display w-full rounded-2xl bg-[var(--red)] py-4 text-2xl text-white shadow-[0_8px_24px_rgba(217,58,43,0.45)] transition-transform active:scale-[0.98] disabled:opacity-60"
        >
          {create.isPending ? "EMBARALHANDO…" : "▶ JOGAR SOLO"}
        </button>
        <p className="-mt-2 text-center text-xs text-[var(--dim)]">
          Você + bots na mesa, partida começa na hora.
        </p>

        <div className="border-t border-[var(--border)] pt-4">
          <div className="mb-2 text-sm font-extrabold">Jogar com a galera</div>
          <div className="flex flex-wrap gap-2">
            <label className="flex cursor-pointer items-center gap-2 rounded-full border border-[var(--border)] bg-black/25 px-3 py-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={fillBots}
                onChange={(e) => setFillBots(e.target.checked)}
                className="h-4 w-4 accent-[#e8b23a]"
              />
              Completar com bots (misto)
            </label>
            <label className="flex cursor-pointer items-center gap-2 rounded-full border border-[var(--border)] bg-black/25 px-3 py-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setIsPublic(e.target.checked)}
                className="h-4 w-4 accent-[#e8b23a]"
              />
              Sala pública
            </label>
          </div>
          <button
            type="button"
            disabled={create.isPending}
            onClick={() => {
              setError("");
              create.mutate(false);
            }}
            className="mt-3 w-full rounded-2xl bg-[var(--accent)] py-3.5 text-lg font-extrabold text-[var(--on-accent)] transition-transform active:scale-[0.98] disabled:opacity-60"
          >
            Criar sala e pegar o código
          </button>
          <div className="mt-3 flex gap-2">
            <input
              {...FIELDS.joinRoom.code}
              aria-label="Código da sala"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().slice(0, 8))}
              placeholder="CÓDIGO"
              className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-black/30 px-3 py-2.5 text-center font-display text-lg tracking-[0.3em] outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              disabled={join.isPending || joinCode.trim().length < 4}
              onClick={() => {
                setError("");
                join.mutate(joinCode);
              }}
              className="rounded-xl border border-[var(--accent)] px-5 py-2.5 font-extrabold text-[var(--accent)] disabled:opacity-50"
            >
              Entrar
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-3 rounded-xl bg-[var(--red)]/20 px-3 py-2 text-sm font-semibold text-red-200">
              {error}
            </p>
          )}
        </div>

        {publicRooms.data && (
          <div className="border-t border-[var(--border)] pt-4">
            <div className="mb-2 text-sm font-extrabold">Salas públicas esperando</div>
            {publicRooms.data.rooms.length === 0 && (
              <p className="text-sm text-[var(--dim)]">
                Nenhuma sala pública aberta agora. Cria uma marcando “Sala pública”
                que ela aparece aqui pra galera sentar.
              </p>
            )}
            <ul className="space-y-2">
              {publicRooms.data.rooms.map((r) => (
                <li
                  key={r.code}
                  className="flex items-center justify-between gap-2 rounded-xl bg-black/25 px-3 py-2.5"
                >
                  <div className="min-w-0 text-sm">
                    <span className="font-display tracking-widest text-[var(--accent)]">{r.code}</span>{" "}
                    <span className="font-semibold">{r.hostName}</span>
                    <span className="text-[var(--dim)]">
                      {" "}· {r.variant === "paulista" ? "Paulista" : "Mineiro"} · {r.mode} ·{" "}
                      {r.seatsTaken}/{r.seatsTotal}
                      {r.fillBots ? " · com bots" : " · só players"}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={join.isPending}
                    onClick={() => join.mutate(r.code)}
                    className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-extrabold text-[var(--on-accent)]"
                  >
                    Sentar
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* stats */}
      <section className="wood-panel mt-5 rounded-3xl p-4" aria-label="Suas estatísticas">
        <div className="flex items-baseline justify-between">
          <h2 className="font-display text-lg text-amber-100">🏆 Suas vitórias</h2>
          {s && s.streak > 1 && (
            <span className="rounded-full bg-[var(--red)] px-2.5 py-0.5 text-xs font-extrabold text-white">
              🔥 {s.streak} seguidas
            </span>
          )}
        </div>
        {stats.isPending ? (
          <p className="mt-2 text-sm text-amber-100/70">Carregando placar…</p>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-2xl bg-black/35 px-2 py-3">
                <div className="font-display text-3xl text-[var(--accent)]">{s?.winsBots ?? 0}</div>
                <div className="text-[11px] font-bold uppercase tracking-wide text-amber-100/75">vs Bots</div>
              </div>
              <div className="rounded-2xl bg-black/35 px-2 py-3">
                <div className="font-display text-3xl text-[var(--accent)]">{s?.winsMixed ?? 0}</div>
                <div className="text-[11px] font-bold uppercase tracking-wide text-amber-100/75">Mistas</div>
              </div>
              <div className="rounded-2xl bg-black/35 px-2 py-3">
                <div className="font-display text-3xl text-[var(--accent)]">{s?.winsPvp ?? 0}</div>
                <div className="text-[11px] font-bold uppercase tracking-wide text-amber-100/75">vs Players</div>
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm text-amber-50">
              <div className="flex justify-between"><dt className="text-amber-100/70">Partidas</dt><dd className="font-bold">{s?.games ?? 0}</dd></div>
              <div className="flex justify-between"><dt className="text-amber-100/70">Aproveitamento</dt><dd className="font-bold">{winRate}%</dd></div>
              <div className="flex justify-between"><dt className="text-amber-100/70">Trucos vencidos</dt><dd className="font-bold">{s?.trucosWon ?? 0}</dd></div>
              <div className="flex justify-between"><dt className="text-amber-100/70">Trucos aceitos</dt><dd className="font-bold">{s?.trucosAccepted ?? 0}</dd></div>
              <div className="flex justify-between"><dt className="text-amber-100/70">Sequência atual</dt><dd className="font-bold">{s?.streak ?? 0}</dd></div>
              <div className="flex justify-between"><dt className="text-amber-100/70">Melhor sequência</dt><dd className="font-bold">{s?.bestStreak ?? 0}</dd></div>
            </dl>
            {(!s || s.games === 0) && (
              <p className="mt-2 text-sm text-amber-100/80">
                Nenhuma partida ainda. Grita o primeiro truco aí em cima que o placar
                começa a contar.
              </p>
            )}
          </>
        )}
      </section>

      {showRules && <RulesModal onClose={() => setShowRules(false)} />}
    </main>
  );
}

function RulesModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center" role="dialog" aria-label="Regras do truco">
      <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl">📖 Como joga</h2>
          <button type="button" onClick={onClose} aria-label="Fechar regras" className="rounded-full bg-black/40 px-3 py-1.5 font-bold">
            ✕
          </button>
        </div>
        <div className="mt-3 space-y-3 text-sm leading-relaxed text-[var(--text)]/90">
          <p>
            Cada um recebe <strong>3 cartas</strong>. A mão é melhor de 3 vazas: quem
            leva 2 vazas marca os tentos da mão. Primeiro time a <strong>12 tentos</strong> ganha a partida.
          </p>
          <p>
            Força das cartas comuns: <strong>3 &gt; 2 &gt; A &gt; K &gt; J &gt; Q &gt; 7 &gt; 6 &gt; 5 &gt; 4</strong>.
            Acima de todas ficam as <strong>manilhas</strong> (cartas com selo dourado).
          </p>
          <p>
            <strong className="text-[var(--accent)]">Paulista:</strong> vira-se uma carta (a
            “vira”) e as manilhas são as 4 cartas do valor seguinte. Entre manilhas:
            paus (Zap) &gt; copas &gt; espadas (Espadilha) &gt; ouros (Pica-fumo). A mão vale
            1, e o truco sobe pra <strong>3 → 6 → 9 → 12</strong>.
          </p>
          <p>
            <strong className="text-[var(--accent)]">Mineiro:</strong> sem vira — manilhas fixas:
            <strong> 4♣ Zap &gt; 7♥ Copas &gt; A♠ Espadilha &gt; 7♦ Pica-fumo</strong>. A mão vale
            2, e o truco sobe pra <strong>4 → 6 → 10 → 12</strong>.
          </p>
          <p>
            Na sua vez, antes de jogar, você pode gritar <strong>TRUCO!</strong> O outro time
            aceita (<strong>DESCE!</strong>), corre (<strong>CORRO!</strong> — quem pediu marca o
            valor anterior) ou aumenta de volta. Só aumenta quem não fez o último pedido.
          </p>
          <p>
            <strong>Empate (cangou):</strong> empatou a 1ª, a 2ª decide. Ganhou a 1ª e empatou a
            2ª, já levou a mão. Empatou tudo, leva quem saiu primeiro (a mão).
          </p>
          <p>
            <strong>Carta coberta:</strong> da 2ª vaza pra frente dá pra jogar a carta virada
            pra esconder o jogo — ela nunca ganha a vaza.
          </p>
          <p>
            <strong>Mão de onze</strong> (Paulista, 11 tentos) / <strong>mão de dez</strong> (Mineiro,
            10 tentos): o time vê as cartas do parceiro e decide — jogar vale 3 (ou 4 no
            Mineiro), correr entrega 1 (ou 2) pro adversário. Sem truco nessa mão.
          </p>
          <p>
            <strong>Mão de ferro:</strong> os dois times na mão especial — todo mundo joga no
            escuro, sem ver as próprias cartas. Quem levar, fecha a partida.
          </p>
        </div>
        <button type="button" onClick={onClose} className="mt-4 w-full rounded-2xl bg-[var(--accent)] py-3 font-extrabold text-[var(--on-accent)]">
          Bora jogar
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ table

function Table({
  code,
  playerKey,
  sound,
  setSound,
  exit,
}: {
  code: string;
  playerKey: string;
  sound: boolean;
  setSound: (s: boolean) => void;
  exit: () => void;
}) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<number | null>(null);
  const [covered, setCovered] = useState(false);
  const [error, setError] = useState("");
  const [chatText, setChatText] = useState("");
  const [chatError, setChatError] = useState("");
  const [showTaunts, setShowTaunts] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [suaVezKey, setSuaVezKey] = useState(0);

  const roomQuery = useQuery({
    queryKey: ["room", code],
    queryFn: () => api.getRoom({ code, playerKey }),
    refetchInterval: 700,
  });
  const room = roomQuery.data?.room;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 300);
    return () => clearInterval(t);
  }, []);

  const act = useMutation({
    mutationFn: async (fn: () => Promise<{ room: Room }>) => fn(),
    onSuccess: (data) => {
      queryClient.setQueryData(["room", code], data);
      setError("");
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Algo deu errado. Tenta de novo."),
  });

  const leave = useMutation({
    mutationFn: () => api.leaveRoom({ code, playerKey }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["stats", playerKey] });
      exit();
    },
  });

  // Sounds + vibration from fresh events; "SUA VEZ" banner on turn change.
  const lastEventId = useRef(0);
  const prevTurnMine = useRef(false);
  const prevPhase = useRef<string>("");
  useEffect(() => {
    if (!room) return;
    const fresh = room.events.filter((e) => e.id > lastEventId.current);
    if (fresh.length > 0) {
      lastEventId.current = Math.max(...fresh.map((e) => e.id));
      if (sound) {
        for (const e of fresh) {
          if (e.kind === "shout") {
            if (e.text.startsWith("CORRO")) sfx.run();
            else sfx.shout();
          }
        }
      }
      const shoutAgainstMe = fresh.some(
        (e) =>
          e.kind === "shout" &&
          e.seat >= 0 &&
          room.mySeat >= 0 &&
          room.seats[e.seat]?.team !== room.seats[room.mySeat]?.team,
      );
      if (shoutAgainstMe && navigator.vibrate) navigator.vibrate([80, 40, 80]);
    }
    if (room.phase === "dealing" && prevPhase.current !== "dealing" && sound) sfx.deal();
    if (room.phase === "matchEnd" && prevPhase.current !== "matchEnd") {
      queryClient.invalidateQueries({ queryKey: ["stats", playerKey] });
      const myTeam = room.seats[room.mySeat]?.team;
      if (sound && room.matchWinner === myTeam) sfx.win();
    }
    prevPhase.current = room.phase;

    const myTurn =
      room.phase === "playing" && !room.pendingBet && room.turn === room.mySeat;
    if (myTurn && !prevTurnMine.current) {
      setSuaVezKey((k) => k + 1);
      if (sound) sfx.turn();
      if (navigator.vibrate) navigator.vibrate(60);
    }
    prevTurnMine.current = myTurn;
  }, [room, sound, playerKey, queryClient]);

  // Card slap when a new card lands on the table.
  const prevTrickLen = useRef(0);
  useEffect(() => {
    if (!room) return;
    if (room.trick.length > prevTrickLen.current && sound) sfx.card();
    prevTrickLen.current = room.trick.length;
  }, [room, sound]);

  // Reset selection when the hand changes under us.
  const handCount = room?.myHandCount ?? 0;
  useEffect(() => {
    if (selected !== null && selected >= handCount) setSelected(null);
  }, [handCount, selected]);

  if (roomQuery.isPending) {
    return (
      <main className="flex min-h-[70vh] flex-col items-center justify-center gap-3 px-4 text-center">
        <div className="font-display text-3xl">Embaralhando…</div>
        <p className="text-sm text-[var(--dim)]">Entrando na sala {code}</p>
      </main>
    );
  }
  if (roomQuery.error || !room) {
    return (
      <main className="flex min-h-[70vh] flex-col items-center justify-center gap-4 px-4 text-center">
        <div className="font-display text-2xl">Ops!</div>
        <p className="max-w-sm text-sm text-[var(--dim)]">
          {roomQuery.error instanceof Error
            ? roomQuery.error.message
            : "Não consegui abrir essa sala."}
        </p>
        <button
          type="button"
          onClick={exit}
          className="rounded-2xl bg-[var(--accent)] px-6 py-3 font-extrabold text-[var(--on-accent)]"
        >
          Voltar pra entrada
        </button>
      </main>
    );
  }

  const mySeat = room.mySeat;
  const myTeam = mySeat >= 0 ? (room.seats[mySeat]?.team ?? 0) : 0;
  const theirTeam = myTeam === 0 ? 1 : 0;
  const n = room.seats.length;
  const rel = (seat: number) => (seat - Math.max(mySeat, 0) + n) % n;

  const canPlay =
    room.phase === "playing" && !room.pendingBet && room.turn === mySeat;
  const canCall =
    canPlay &&
    room.special === "none" &&
    room.betStep < 4 &&
    room.lastBetTeam !== myTeam;
  const nextBetLabel = room.betLabels[room.betStep + 1] ?? "";
  const mustRespond =
    room.pendingBet !== null &&
    room.seats[room.pendingBet.bySeat]?.team !== myTeam;
  const waitingResponse =
    room.pendingBet !== null &&
    room.seats[room.pendingBet.bySeat]?.team === myTeam;
  const decidingSpecial =
    room.phase === "mao11" && room.specialTeam === myTeam;
  const canCover = room.trickResults.length >= 1 && room.special !== "ferro";

  const latestShout = [...room.events]
    .reverse()
    .find((e) => e.kind === "shout" && now - e.at < 1900);
  const latestInfo = [...room.events]
    .reverse()
    .find((e) => e.kind === "info" && now - e.at < 2800);
  const bubbleFor = (seat: number) =>
    [...room.events]
      .reverse()
      .find((e) => e.seat === seat && e.kind !== "info" && now - e.at < 3000);

  const playSelected = (idx: number) => {
    act.mutate(() =>
      api.playCard({
        code,
        playerKey,
        cardIndex: idx,
        covered: covered && canCover,
      }),
    );
    setSelected(null);
    setCovered(false);
  };

  const seatChip = (seatIdx: number) => {
    const seat = room.seats[seatIdx];
    const r = rel(seatIdx);
    const pos =
      n === 2
        ? r === 0
          ? "bottom-1 left-1/2 -translate-x-1/2"
          : "top-1 left-1/2 -translate-x-1/2"
        : r === 0
          ? "bottom-1 left-1/2 -translate-x-1/2"
          : r === 1
            ? "right-1 top-1/2 -translate-y-1/2"
            : r === 2
              ? "top-1 left-1/2 -translate-x-1/2"
              : "left-1 top-1/2 -translate-y-1/2";
    if (!seat) {
      return (
        <div key={seatIdx} className={`absolute ${pos} z-10`}>
          <div className="rounded-full border border-dashed border-white/35 bg-black/35 px-3 py-1.5 text-xs font-bold text-white/70">
            lugar vazio
          </div>
        </div>
      );
    }
    const isTurn =
      (room.phase === "playing" && !room.pendingBet && room.turn === seatIdx) ||
      (room.pendingBet !== null &&
        seat.team !== room.seats[room.pendingBet.bySeat]?.team &&
        room.phase === "playing");
    const bubble = bubbleFor(seatIdx);
    return (
      <div key={seatIdx} className={`absolute ${pos} z-20 flex flex-col items-center`}>
        {bubble && (
          <div className="bubble-pop mb-1 max-w-[150px] rounded-2xl bg-white px-2.5 py-1 text-center text-xs font-extrabold text-zinc-900 shadow-lg">
            {bubble.text}
          </div>
        )}
        <div
          className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-extrabold shadow-lg ${
            seat.team === myTeam
              ? "bg-[#14532d] text-emerald-50"
              : "bg-[#5b1a12] text-red-50"
          } ${isTurn ? "turn-glow" : "ring-1 ring-white/25"}`}
        >
          <span aria-hidden>{seat.kind === "bot" ? "🤖" : "🧑"}</span>
          <span className="max-w-[110px] truncate">{seat.name}</span>
          {seatIdx === room.dealer && room.phase !== "lobby" && (
            <span className="rounded-full bg-[var(--accent)] px-1.5 text-[10px] font-black text-[var(--on-accent)]" title="Está dando as cartas">
              DÁ
            </span>
          )}
          {seat.idleBot && <span className="text-[10px] opacity-80">(bot)</span>}
        </div>
        {seatIdx !== mySeat && room.phase !== "lobby" && (
          <div className="mt-1 flex -space-x-2" aria-label={`${seat.cardCount} cartas na mão`}>
            {Array.from({ length: seat.cardCount }).map((_, i) => (
              <CardBack key={i} className="w-5 shadow-md" style={{ transform: `rotate(${(i - 1) * 7}deg)` }} />
            ))}
          </div>
        )}
        {seatIdx !== mySeat &&
          room.partnerHand &&
          rel(seatIdx) === 2 && (
            <div className="mt-1 flex -space-x-3">
              {room.partnerHand.map((c, i) => (
                <CardFace key={i} card={c} room={room} className="w-9" />
              ))}
            </div>
          )}
      </div>
    );
  };

  const trickPos = (seatIdx: number): React.CSSProperties => {
    const r = rel(seatIdx);
    const base: React.CSSProperties = {
      position: "absolute",
      left: "50%",
      top: "50%",
      zIndex: 15,
    };
    if (n === 2) {
      return r === 0
        ? { ...base, transform: "translate(-50%, 6%) rotate(-3deg)" }
        : { ...base, transform: "translate(-50%, -106%) rotate(3deg)" };
    }
    switch (r) {
      case 0:
        return { ...base, transform: "translate(-50%, 10%) rotate(-3deg)" };
      case 1:
        return { ...base, transform: "translate(18%, -50%) rotate(5deg)" };
      case 2:
        return { ...base, transform: "translate(-50%, -110%) rotate(2deg)" };
      default:
        return { ...base, transform: "translate(-118%, -50%) rotate(-5deg)" };
    }
  };

  // Highlight the current winning card while the trick is shown.
  let winningSeat: number | null = null;
  if (room.phase === "trickEnd") {
    let best = -1;
    let tied = false;
    for (const p of room.trick) {
      if (p.covered || !p.card) continue;
      const s = strengthClient(room, p.card);
      if (s > best) {
        best = s;
        winningSeat = p.seat;
        tied = false;
      } else if (s === best && winningSeat !== null) {
        if (room.seats[p.seat]?.team !== room.seats[winningSeat]?.team) tied = true;
      }
    }
    if (tied) winningSeat = null;
  }

  const myHandCards: (CardT | null)[] =
    room.myHand ?? Array.from({ length: room.myHandCount }, () => null);

  return (
    <OneScreen className="mx-auto w-full max-w-3xl px-2 pb-safe sm:px-4">
      {/* header / scoreboard */}
      <header className="pt-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => leave.mutate()}
            className="rounded-full border border-[var(--border)] bg-black/35 px-3 py-1.5 text-sm font-bold"
          >
            ← Sair
          </button>
          <div className="text-center text-xs font-bold text-[var(--dim)]">
            {room.variant === "paulista" ? "Paulista" : "Mineiro"} · {room.mode} · sala{" "}
            <span className="font-display tracking-[0.2em] text-[var(--accent)]">{room.code}</span>
            {room.category && (
              <>
                {" "}·{" "}
                {room.category === "bots"
                  ? "vs bots"
                  : room.category === "mixed"
                    ? "mesa mista"
                    : "só players"}
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSound(!sound)}
            aria-label={sound ? "Desligar som" : "Ligar som"}
            className="rounded-full border border-[var(--border)] bg-black/35 px-3 py-1.5 text-sm font-bold"
          >
            {sound ? "🔊" : "🔇"}
          </button>
        </div>

        <div className="wood-panel mt-2 flex items-center justify-between rounded-2xl px-3 py-2">
          <div className="text-center">
            <div className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-200/80">Nós</div>
            <div className="font-display text-3xl leading-none text-white">{room.scores[myTeam]}</div>
          </div>
          <div className="text-center">
            <div className="rounded-full bg-black/40 px-3 py-1 text-xs font-extrabold text-amber-100">
              {room.phase === "lobby"
                ? "esperando a galera"
                : room.special === "ferro"
                  ? `MÃO DE FERRO · vale ${room.handValue}`
                  : room.special === "mao11"
                    ? `${room.variant === "paulista" ? "MÃO DE ONZE" : "MÃO DE DEZ"} · vale ${room.handValue}`
                    : `mão ${room.handNumber} · vale ${room.handValue} ${room.handValue === 1 ? "tento" : "tentos"}`}
            </div>
            <div className="mt-1.5 flex items-center justify-center gap-1" aria-label="Resultado das vazas">
              {[0, 1, 2].map((i) => {
                const res = room.trickResults[i];
                return (
                  <span
                    key={i}
                    className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-black ${
                      res === undefined
                        ? "bg-black/35 text-white/40"
                        : res === "tie"
                          ? "bg-zinc-400 text-zinc-900"
                          : res === myTeam
                            ? "bg-emerald-400 text-emerald-950"
                            : "bg-red-400 text-red-950"
                    }`}
                  >
                    {res === undefined ? "·" : res === "tie" ? "=" : res === myTeam ? "✓" : "✗"}
                  </span>
                );
              })}
            </div>
          </div>
          <div className="text-center">
            <div className="text-[10px] font-extrabold uppercase tracking-widest text-red-200/80">Eles</div>
            <div className="font-display text-3xl leading-none text-white">{room.scores[theirTeam]}</div>
          </div>
        </div>
      </header>

      {/* table */}
      <OneScreen.Fill className="py-2">
        <div className="felt-table relative h-full min-h-[300px] w-full overflow-hidden rounded-[2.2rem]">
          {room.seats.map((_, i) => seatChip(i))}

          {/* vira / manilha info */}
          {room.phase !== "lobby" && room.variant === "paulista" && room.vira && (
            <div className="absolute left-3 top-3 z-10 text-center">
              <CardFace card={room.vira} room={room} className="w-11 rotate-[-6deg] sm:w-14" />
              <div className="mt-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-extrabold text-amber-100">
                VIRA · manilha é {room.manilhaRank}
              </div>
            </div>
          )}
          {room.phase !== "lobby" && room.variant === "mineiro" && (
            <div className="absolute left-2 top-2 z-10 rounded-2xl bg-black/45 px-2 py-1.5 text-[10px] font-bold leading-relaxed text-amber-100">
              <div className="text-[9px] uppercase tracking-widest text-amber-200/70">Manilhas</div>
              <div>4♣ Zap</div>
              <div>7♥ Copas</div>
              <div>A♠ Espadilha</div>
              <div>7♦ Pica-fumo</div>
            </div>
          )}

          {/* trick cards */}
          {room.trick.map((p) => (
            <div
              key={`${room.handNumber}-${room.trickResults.length}-${p.seat}`}
              className="play-in"
              style={trickPos(p.seat)}
            >
              {p.card && !p.covered ? (
                <CardFace
                  card={p.card}
                  room={room}
                  className={`w-14 sm:w-[72px] ${winningSeat === p.seat ? "ring-4 ring-[var(--accent)] rounded-[9%]" : ""}`}
                />
              ) : p.covered && p.seat === mySeat && p.card ? (
                <div className="relative">
                  <CardBack className="w-14 opacity-90 sm:w-[72px]" />
                  <div className="absolute inset-0 flex items-center justify-center text-center text-[10px] font-black text-white drop-shadow">
                    sua
                    <br />
                    {p.card.r}
                    {SUIT_SYMBOL[p.card.s]}
                  </div>
                </div>
              ) : (
                <CardBack className="w-14 sm:w-[72px]" />
              )}
            </div>
          ))}

          {/* center shout */}
          {latestShout && room.phase !== "lobby" && (
            <div
              key={latestShout.id}
              className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
            >
              <div
                className={`shout-impact font-display rounded-3xl px-6 py-3 text-5xl shadow-2xl sm:text-6xl ${
                  latestShout.text.startsWith("CORRO")
                    ? "bg-zinc-800 text-zinc-100"
                    : latestShout.text.startsWith("DESCE")
                      ? "bg-emerald-500 text-white"
                      : "bg-[var(--red)] text-white"
                }`}
                style={{ textShadow: "0 3px 0 rgba(0,0,0,.35)" }}
              >
                {latestShout.text}
              </div>
            </div>
          )}

          {/* info toast */}
          {latestInfo && !latestShout && (
            <div className="pointer-events-none absolute left-1/2 top-[16%] z-30 w-max max-w-[90%] -translate-x-1/2">
              <div className="bubble-pop rounded-full bg-black/70 px-4 py-1.5 text-center text-sm font-extrabold text-amber-100">
                {latestInfo.text}
              </div>
            </div>
          )}

          {/* hand end banner */}
          {room.phase === "handEnd" && room.handWinner !== null && (
            <div className="absolute inset-x-0 bottom-[13%] z-30 flex justify-center px-4">
              <div
                className={`bubble-pop rounded-3xl px-5 py-3 text-center shadow-2xl ${
                  room.handWinner === myTeam ? "bg-emerald-600 text-white" : "bg-zinc-800 text-zinc-100"
                }`}
              >
                <div className="font-display text-2xl">
                  {room.handWinner === myTeam ? `Levamos a mão! +${room.handPoints}` : `Eles levaram +${room.handPoints}`}
                </div>
                <div className="text-xs font-semibold opacity-85">{room.handReason}</div>
              </div>
            </div>
          )}

          {room.phase === "dealing" && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
              <div className="rounded-full bg-black/55 px-4 py-1.5 text-sm font-extrabold text-amber-100">
                🃏 Distribuindo as cartas…
              </div>
            </div>
          )}

          {/* lobby overlay */}
          {room.phase === "lobby" && (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/45 p-4">
              <div className="w-full max-w-sm rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 text-center shadow-2xl">
                <div className="text-xs font-extrabold uppercase tracking-widest text-[var(--dim)]">
                  Código da sala
                </div>
                <div className="font-display text-5xl tracking-[0.25em] text-[var(--accent)]">{room.code}</div>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Passa esse código pra galera entrar nessa mesa.
                </p>
                <ul className="mt-4 space-y-1.5 text-left text-sm font-semibold">
                  {room.seats.map((s, i) => (
                    <li key={i} className="flex items-center justify-between rounded-xl bg-black/25 px-3 py-2">
                      <span>
                        {s ? `${s.kind === "bot" ? "🤖" : "🧑"} ${s.name}` : "⏳ esperando…"}
                      </span>
                      <span className={s?.team === myTeam || i % 2 === myTeam ? "text-emerald-300" : "text-red-300"}>
                        {i % 2 === myTeam ? "seu time" : "adversário"}
                      </span>
                    </li>
                  ))}
                </ul>
                {room.fillBots && (
                  <p className="mt-2 text-xs text-[var(--dim)]">
                    Lugares vazios serão completados com bots ({room.difficulty}).
                  </p>
                )}
                {room.isHost ? (
                  <button
                    type="button"
                    disabled={act.isPending}
                    onClick={() => act.mutate(() => api.startMatch({ code, playerKey }))}
                    className="font-display mt-4 w-full rounded-2xl bg-[var(--red)] py-3.5 text-xl text-white disabled:opacity-60"
                  >
                    COMEÇAR A PARTIDA
                  </button>
                ) : (
                  <p className="mt-4 rounded-2xl bg-black/30 px-3 py-3 text-sm font-bold">
                    Esperando quem criou a sala começar…
                  </p>
                )}
              </div>
            </div>
          )}

          {/* match end overlay */}
          {room.phase === "matchEnd" && room.matchWinner !== null && (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/55 p-4">
              <div className="bubble-pop w-full max-w-sm rounded-3xl border border-[var(--accent)]/60 bg-[var(--surface)] p-6 text-center shadow-2xl">
                <div className="text-5xl">{room.matchWinner === myTeam ? "🏆" : "😅"}</div>
                <div className="font-display mt-2 text-3xl">
                  {room.matchWinner === myTeam ? "VOCÊS VENCERAM!" : "ELES VENCERAM"}
                </div>
                <div className="font-display mt-1 text-xl text-[var(--accent)]">
                  {room.scores[myTeam]} × {room.scores[theirTeam]}
                </div>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  {room.category === "bots"
                    ? "Vitória contra os bots registrada no seu placar."
                    : room.category === "mixed"
                      ? "Mesa mista registrada no seu placar."
                      : "PvP registrado no seu placar."}
                </p>
                <button
                  type="button"
                  disabled={act.isPending}
                  onClick={() => act.mutate(() => api.startMatch({ code, playerKey }))}
                  className="font-display mt-4 w-full rounded-2xl bg-[var(--red)] py-3.5 text-xl text-white disabled:opacity-60"
                >
                  REVANCHE!
                </button>
                <button
                  type="button"
                  onClick={() => leave.mutate()}
                  className="mt-2 w-full rounded-2xl border border-[var(--border)] py-3 font-extrabold"
                >
                  Voltar pra entrada
                </button>
              </div>
            </div>
          )}
        </div>
      </OneScreen.Fill>

      {/* SUA VEZ banner */}
      {canPlay && (
        <div key={suaVezKey} className="pointer-events-none relative z-30 -mb-9 flex justify-center">
          <span className="sua-vez font-display rounded-full bg-[var(--accent)] px-5 py-1.5 text-xl text-[var(--on-accent)] shadow-xl">
            SUA VEZ!
          </span>
        </div>
      )}

      {/* action zone */}
      <div className="space-y-2 pt-1">
        {error && (
          <p role="alert" className="rounded-xl bg-[var(--red)]/25 px-3 py-2 text-center text-sm font-bold text-red-100">
            {error}
          </p>
        )}

        {decidingSpecial && (
          <div className="rounded-3xl border border-[var(--accent)]/70 bg-black/50 p-3 text-center">
            <div className="font-display text-lg text-[var(--accent)]">
              {room.variant === "paulista" ? "MÃO DE ONZE!" : "MÃO DE DEZ!"}
            </div>
            <p className="text-sm text-[var(--text)]/90">
              {room.mode === "2v2"
                ? "Você está vendo as cartas do parceiro ali em cima. "
                : ""}
              Jogar vale <strong>{room.handValue} tentos</strong>; correr entrega{" "}
              <strong>{room.variant === "paulista" ? 1 : 2}</strong> pra eles.
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={act.isPending}
                onClick={() =>
                  act.mutate(() => api.decideSpecialHand({ code, playerKey, play: true }))
                }
                className="font-display flex-1 rounded-2xl bg-emerald-500 py-3 text-lg text-white disabled:opacity-60"
              >
                VAMO JOGAR!
              </button>
              <button
                type="button"
                disabled={act.isPending}
                onClick={() =>
                  act.mutate(() => api.decideSpecialHand({ code, playerKey, play: false }))
                }
                className="font-display flex-1 rounded-2xl bg-zinc-700 py-3 text-lg text-white disabled:opacity-60"
              >
                CORRO
              </button>
            </div>
          </div>
        )}

        {room.phase === "mao11" && !decidingSpecial && (
          <p className="rounded-2xl bg-black/40 px-3 py-2.5 text-center text-sm font-bold">
            Eles estão na {room.variant === "paulista" ? "mão de onze" : "mão de dez"} decidindo se jogam…
          </p>
        )}

        {mustRespond && room.pendingBet && (
          <div className="rounded-3xl border border-[var(--red)]/70 bg-black/50 p-3">
            <p className="text-center text-sm font-bold">
              Pediram <span className="font-display text-[var(--red)]">{room.betLabels[room.pendingBet.step]}!</span>{" "}
              A mão passa a valer {room.ladder[room.pendingBet.step]}. E aí?
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={act.isPending}
                onClick={() =>
                  act.mutate(() => api.respondBet({ code, playerKey, response: "accept" }))
                }
                className="font-display flex-1 rounded-2xl bg-emerald-500 py-3.5 text-xl text-white shadow-lg disabled:opacity-60"
              >
                DESCE!
              </button>
              {room.pendingBet.step < 4 && (
                <button
                  type="button"
                  disabled={act.isPending}
                  onClick={() =>
                    act.mutate(() => api.respondBet({ code, playerKey, response: "raise" }))
                  }
                  className="font-display gold-pulse flex-1 rounded-2xl bg-[var(--accent)] py-3.5 text-xl text-[var(--on-accent)] shadow-lg disabled:opacity-60"
                >
                  {room.betLabels[room.pendingBet.step + 1]}!
                </button>
              )}
              <button
                type="button"
                disabled={act.isPending}
                onClick={() =>
                  act.mutate(() => api.respondBet({ code, playerKey, response: "run" }))
                }
                className="font-display flex-1 rounded-2xl bg-zinc-700 py-3.5 text-xl text-white disabled:opacity-60"
              >
                CORRO
              </button>
            </div>
          </div>
        )}

        {waitingResponse && room.pendingBet && (
          <p className="rounded-2xl bg-black/40 px-3 py-2.5 text-center text-sm font-bold">
            Vocês pediram {room.betLabels[room.pendingBet.step]}… esperando a resposta deles 👀
          </p>
        )}

        {room.phase === "playing" && !room.pendingBet && !canPlay && mySeat >= 0 && (
          <p className="text-center text-sm font-semibold text-[var(--dim)]">
            Vez de {room.seats[room.turn]?.name ?? "…"}
            {room.seats[room.turn]?.kind === "bot" ? " pensando…" : ""}
          </p>
        )}

        {/* hand + play controls */}
        {room.phase !== "lobby" && room.phase !== "matchEnd" && mySeat >= 0 && (
          <div
            className={`flex items-end justify-center gap-2 pb-1 transition-opacity ${
              canPlay ? "" : "opacity-75"
            }`}
          >
            {canCall && (
              <button
                type="button"
                disabled={act.isPending}
                onClick={() => act.mutate(() => api.callBet({ code, playerKey }))}
                className="font-display gold-pulse mb-3 shrink-0 rounded-2xl bg-[var(--red)] px-4 py-4 text-xl text-white shadow-[0_8px_24px_rgba(217,58,43,0.5)] disabled:opacity-60"
              >
                {nextBetLabel}!
              </button>
            )}
            <div className="flex items-end justify-center">
              {myHandCards.map((card, idx) => {
                const isSel = selected === idx;
                const rot = (idx - (myHandCards.length - 1) / 2) * 6;
                return (
                  <button
                    key={`${room.handNumber}-${idx}-${card ? card.r + card.s : "back"}`}
                    type="button"
                    disabled={!canPlay || act.isPending}
                    aria-label={
                      card
                        ? `Jogar ${card.r} de ${SUIT_NAME[card.s]}`
                        : `Jogar carta fechada ${idx + 1}`
                    }
                    aria-pressed={isSel}
                    onClick={() => {
                      if (isSel) playSelected(idx);
                      else setSelected(idx);
                    }}
                    className="deal-in -mx-1 transition-transform duration-150 disabled:cursor-default"
                    style={{
                      transform: `rotate(${rot}deg) translateY(${isSel ? -18 : Math.abs(rot) * 0.7}px) scale(${isSel ? 1.07 : 1})`,
                      animationDelay: `${idx * 0.12}s`,
                      zIndex: isSel ? 5 : idx,
                    }}
                  >
                    {card ? (
                      <CardFace card={card} room={room} className="w-[72px] sm:w-[88px]" />
                    ) : (
                      <CardBack className="w-[72px] sm:w-[88px]" />
                    )}
                  </button>
                );
              })}
              {myHandCards.length === 0 && (
                <p className="py-6 text-sm font-semibold text-[var(--dim)]">Sem cartas na mão</p>
              )}
            </div>
            <div className="mb-3 flex shrink-0 flex-col gap-2">
              {canPlay && selected !== null && (
                <button
                  type="button"
                  disabled={act.isPending}
                  onClick={() => playSelected(selected)}
                  className="font-display rounded-2xl bg-emerald-500 px-4 py-3 text-base text-white shadow-lg disabled:opacity-60"
                >
                  JOGAR
                </button>
              )}
              {canPlay && canCover && (
                <button
                  type="button"
                  aria-pressed={covered}
                  onClick={() => setCovered(!covered)}
                  className={`rounded-2xl px-3 py-2.5 text-xs font-extrabold ${
                    covered
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "border border-[var(--border)] bg-black/40"
                  }`}
                >
                  {covered ? "🙈 coberta" : "jogar coberta"}
                </button>
              )}
            </div>
          </div>
        )}
        {canPlay && (
          <p className="-mt-1 text-center text-xs text-[var(--dim)]">
            Toca numa carta pra levantar, toca de novo pra jogar.
            {room.special === "ferro" ? " Mão de ferro: você não vê suas cartas!" : ""}
          </p>
        )}

        {/* taunts + chat */}
        {room.phase !== "lobby" && mySeat >= 0 && (
          <div className="pb-2">
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                aria-expanded={showTaunts}
                onClick={() => setShowTaunts(!showTaunts)}
                className="rounded-full border border-[var(--border)] bg-black/35 px-4 py-2 text-sm font-bold"
              >
                📣 Provocar
              </button>
              <button
                type="button"
                aria-expanded={showChat}
                onClick={() => setShowChat(!showChat)}
                className="rounded-full border border-[var(--border)] bg-black/35 px-4 py-2 text-sm font-bold"
              >
                💬 Chat{room.chat.length > 0 ? ` (${room.chat.length})` : ""}
              </button>
            </div>
            {showTaunts && (
              <div className="mt-2 flex flex-wrap justify-center gap-1.5">
                {TAUNTS.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      act.mutate(() => api.sendChat({ code, playerKey, text: t }));
                      setShowTaunts(false);
                    }}
                    className="rounded-full bg-[var(--surface2)] px-3 py-1.5 text-sm font-semibold"
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
            {showChat && (
              <div className="mx-auto mt-2 max-w-md rounded-2xl border border-[var(--border)] bg-black/40 p-3">
                <div className="max-h-28 space-y-1 overflow-y-auto text-sm">
                  {room.chat.length === 0 && (
                    <p className="text-[var(--dim)]">Ninguém falou nada ainda.</p>
                  )}
                  {room.chat.slice(-12).map((m) => (
                    <p key={m.id}>
                      <strong className={room.seats[m.seat]?.team === myTeam ? "text-emerald-300" : "text-red-300"}>
                        {m.name}:
                      </strong>{" "}
                      {m.text}
                    </p>
                  ))}
                </div>
                <form
                  className="mt-2 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!chatText.trim()) {
                      setChatError("Escreve alguma coisa antes de enviar.");
                      return;
                    }
                    setChatError("");
                    act.mutate(() =>
                      api.sendChat({ code, playerKey, text: chatText.trim() }),
                    );
                    setChatText("");
                  }}
                >
                  <input
                    {...FIELDS.sendChat.text}
                    aria-label="Mensagem pro chat da mesa"
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value.slice(0, 80))}
                    placeholder="Fala aí…"
                    className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-black/40 px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-extrabold text-[var(--on-accent)]"
                  >
                    Enviar
                  </button>
                </form>
                {chatError && (
                  <p role="alert" className="mt-1.5 text-xs font-semibold text-red-300">
                    {chatError}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </OneScreen>
  );
}
