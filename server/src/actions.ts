// Truco Paulista / Mineiro — authoritative game engine + room actions.
//
// The whole room state (seats, hands, trick, bets, chat, events) lives as
// JSON in the `rooms` table. Every action loads the state, applies the move,
// runs `advance()` (timed phase transitions + bot turns whose humanized
// delay has elapsed) and saves it back. Clients poll `getRoom`, which is
// what drives bots and timers forward — no websockets needed.
//
// Rules implemented:
// - 40-card deck (4 5 6 7 Q J K A 2 3), 3 cards each, best of 3 tricks.
// - Paulista: vira defines manilhas (next rank), suit order
//   ouros < espadas < copas < paus; hand worth 1, ladder 3/6/9/12,
//   mão de onze (play = 3, run = opponent +1), mão de ferro blind at 11x11.
// - Mineiro: fixed manilhas 4♣ zap > 7♥ copas > A♠ espadilha > 7♦ pica-fumo;
//   hand worth 2, ladder 4/6/10/12, mão de dez (play = 4, run = opponent +2),
//   mão de ferro blind at 10x10.
// - Tie ("cangou"): 1st trick tie -> 2nd decides; 1st winner + 2nd tie ->
//   1st winner takes the hand; split tricks + 3rd tie -> 1st winner;
//   all three tied -> the mão (hand leader) team takes it.
// - Covered card allowed from the 2nd trick on; never wins a trick.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, desc, eq, lt } from "drizzle-orm";
import * as schema from "./schema";

// ---------------------------------------------------------------- types

type Variant = "paulista" | "mineiro";
type Mode = "1v1" | "2v2";
type Difficulty = "facil" | "medio" | "dificil";
type Phase =
  | "lobby"
  | "dealing"
  | "mao11"
  | "playing"
  | "trickEnd"
  | "handEnd"
  | "matchEnd";
type Category = "bots" | "mixed" | "pvp";

interface Card {
  r: string; // rank: 4 5 6 7 Q J K A 2 3
  s: string; // suit: o=ouros e=espadas c=copas p=paus
}

interface Seat {
  kind: "human" | "bot";
  name: string;
  playerKey: string | null;
  team: 0 | 1;
  hand: Card[];
  lastSeen: number;
  idleBot: boolean; // human seat temporarily driven by a bot (idle > 2min)
  trucosWon: number;
  trucosAccepted: number;
}

interface TrickPlay {
  seat: number;
  card: Card;
  covered: boolean;
}

interface GameEvent {
  id: number;
  seat: number;
  text: string;
  kind: "shout" | "say" | "info";
  at: number;
}

interface ChatMsg {
  id: number;
  seat: number;
  name: string;
  text: string;
  at: number;
}

interface PendingBet {
  bySeat: number; // who called the current step
  turnSeat: number; // who must play a card once the bet resolves
  step: number; // ladder index being proposed
  since: number;
}

interface RoomState {
  code: string;
  variant: Variant;
  mode: Mode;
  difficulty: Difficulty;
  fillBots: boolean;
  isPublic: boolean;
  hostKey: string;
  phase: Phase;
  seats: (Seat | null)[];
  scores: [number, number];
  dealer: number;
  leader: number;
  turn: number;
  vira: Card | null;
  betStep: number;
  lastBetTeam: number | null;
  lastCallerSeat: number | null;
  pendingBet: PendingBet | null;
  trick: TrickPlay[];
  lastTrick: TrickPlay[];
  lastTrickWinnerSeat: number | null;
  trickResults: (0 | 1 | "tie")[];
  special: "none" | "mao11" | "ferro";
  specialTeam: number | null;
  handNumber: number;
  handWinner: number | null;
  handPoints: number;
  handReason: string;
  matchWinner: number | null;
  category: Category | null;
  statsRecorded: boolean;
  events: GameEvent[];
  chat: ChatMsg[];
  seq: number;
  botDueAt: number;
  phaseDueAt: number;
  createdAt: number;
  updatedAt: number;
}

// ---------------------------------------------------------------- constants

const RANKS = ["4", "5", "6", "7", "Q", "J", "K", "A", "2", "3"];
const SUITS = ["o", "e", "c", "p"]; // ouros < espadas < copas < paus
const LADDERS: Record<Variant, number[]> = {
  paulista: [1, 3, 6, 9, 12],
  mineiro: [2, 4, 6, 10, 12],
};
const BET_LABELS: Record<Variant, string[]> = {
  paulista: ["", "TRUCO", "SEIS", "NOVE", "DOZE"],
  mineiro: ["", "TRUCO", "SEIS", "DEZ", "DOZE"],
};
const BOT_NAMES = ["Zé", "Maria", "Tonho", "Rita", "Chico", "Lúcia", "Beto", "Nega"];
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

// ---------------------------------------------------------------- helpers

const seatCount = (st: RoomState) => (st.mode === "1v1" ? 2 : 4);
const teamOf = (seat: number): 0 | 1 => (seat % 2 === 0 ? 0 : 1);
const partnerOf = (st: RoomState, seat: number) =>
  st.mode === "1v1" ? -1 : seat ^ 2;
const threshold = (st: RoomState) => (st.variant === "paulista" ? 11 : 10);
const ladder = (st: RoomState) => LADDERS[st.variant];
const betLabel = (st: RoomState, step: number) =>
  BET_LABELS[st.variant][step] ?? "";

function handValue(st: RoomState): number {
  if (st.special === "mao11") return st.variant === "paulista" ? 3 : 4;
  if (st.special === "ferro") return st.variant === "paulista" ? 1 : 2;
  return ladder(st)[st.betStep] ?? ladder(st)[0] ?? 1;
}

function manilhaRank(st: RoomState): string | null {
  if (st.variant !== "paulista" || !st.vira) return null;
  const idx = RANKS.indexOf(st.vira.r);
  return RANKS[(idx + 1) % RANKS.length] ?? null;
}

function isManilha(st: RoomState, card: Card): boolean {
  if (st.variant === "mineiro") {
    return (
      (card.r === "4" && card.s === "p") ||
      (card.r === "7" && card.s === "c") ||
      (card.r === "A" && card.s === "e") ||
      (card.r === "7" && card.s === "o")
    );
  }
  return card.r === manilhaRank(st);
}

/** Higher wins. Manilhas are 100+ (suit order), normal cards 0..9. */
function strength(st: RoomState, card: Card): number {
  if (st.variant === "mineiro") {
    if (card.r === "4" && card.s === "p") return 103;
    if (card.r === "7" && card.s === "c") return 102;
    if (card.r === "A" && card.s === "e") return 101;
    if (card.r === "7" && card.s === "o") return 100;
    return RANKS.indexOf(card.r);
  }
  if (card.r === manilhaRank(st)) return 100 + SUITS.indexOf(card.s);
  return RANKS.indexOf(card.r);
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i];
    a[i] = a[j] as T;
    a[j] = tmp as T;
  }
  return a;
}

function pushEvent(
  st: RoomState,
  seat: number,
  text: string,
  kind: GameEvent["kind"],
  now: number,
) {
  st.seq += 1;
  st.events.push({ id: st.seq, seat, text, kind, at: now });
  if (st.events.length > 40) st.events = st.events.slice(-40);
}

function pushChat(st: RoomState, seat: number, text: string, now: number) {
  const s = st.seats[seat];
  if (!s) return;
  st.seq += 1;
  st.chat.push({ id: st.seq, seat, name: s.name, text, at: now });
  if (st.chat.length > 60) st.chat = st.chat.slice(-60);
}

function makeBotSeat(st: RoomState, seatIdx: number): Seat {
  const used = new Set(st.seats.filter(Boolean).map((s) => s?.name));
  const name =
    BOT_NAMES.find((n) => !used.has(n)) ??
    `Bot ${Math.floor(Math.random() * 90 + 10)}`;
  return {
    kind: "bot",
    name,
    playerKey: null,
    team: teamOf(seatIdx),
    hand: [],
    lastSeen: 0,
    idleBot: false,
    trucosWon: 0,
    trucosAccepted: 0,
  };
}

// ---------------------------------------------------------------- engine

function dealHand(st: RoomState, now: number) {
  const n = seatCount(st);
  st.handNumber += 1;
  st.dealer = (st.dealer + 1) % n;
  st.leader = (st.dealer + 1) % n;
  st.turn = st.leader;
  st.betStep = 0;
  st.lastBetTeam = null;
  st.lastCallerSeat = null;
  st.pendingBet = null;
  st.trick = [];
  st.lastTrick = [];
  st.lastTrickWinnerSeat = null;
  st.trickResults = [];
  st.handWinner = null;
  st.handPoints = 0;
  st.handReason = "";

  const deck = shuffle(
    RANKS.flatMap((r) => SUITS.map((s) => ({ r, s }))),
  );
  let cursor = 0;
  for (let k = 0; k < n; k++) {
    const seatIdx = (st.leader + k) % n;
    const seat = st.seats[seatIdx];
    if (seat) seat.hand = deck.slice(cursor, cursor + 3);
    cursor += 3;
  }
  st.vira = st.variant === "paulista" ? (deck[cursor] ?? null) : null;

  const thr = threshold(st);
  const [s0, s1] = st.scores;
  if (s0 >= thr && s1 >= thr) {
    st.special = "ferro";
    st.specialTeam = null;
    pushEvent(st, -1, "MÃO DE FERRO! Ninguém vê as cartas!", "info", now);
  } else if (s0 >= thr || s1 >= thr) {
    st.special = "mao11";
    st.specialTeam = s0 >= thr ? 0 : 1;
    pushEvent(
      st,
      -1,
      st.variant === "paulista" ? "MÃO DE ONZE!" : "MÃO DE DEZ!",
      "info",
      now,
    );
  } else {
    st.special = "none";
    st.specialTeam = null;
  }

  st.phase = "dealing";
  st.phaseDueAt = now + 1100;
  st.botDueAt = 0;
}

function startMatch(st: RoomState, now: number) {
  const n = seatCount(st);
  for (let i = 0; i < n; i++) {
    if (!st.seats[i] && st.fillBots) st.seats[i] = makeBotSeat(st, i);
  }
  if (st.seats.slice(0, n).some((s) => !s)) {
    throw new Error("Faltam jogadores na mesa. Ative os bots ou espere a galera entrar.");
  }
  const humans = st.seats.filter((s) => s && s.playerKey).length;
  const bots = st.seats.filter((s) => s && !s.playerKey).length;
  st.category = bots === 0 ? "pvp" : humans <= 1 ? "bots" : "mixed";
  st.scores = [0, 0];
  st.matchWinner = null;
  st.statsRecorded = false;
  st.handNumber = 0;
  st.dealer = Math.floor(Math.random() * n) - 1;
  for (const s of st.seats) {
    if (s) {
      s.trucosWon = 0;
      s.trucosAccepted = 0;
      if (s.idleBot) {
        s.kind = "human";
        s.idleBot = false;
      }
    }
  }
  pushEvent(st, -1, "Começou! Boa sorte na mesa!", "info", now);
  dealHand(st, now);
}

function endHand(
  st: RoomState,
  winnerTeam: number,
  points: number,
  reason: string,
  now: number,
) {
  st.scores[winnerTeam as 0 | 1] += points;
  st.handWinner = winnerTeam;
  st.handPoints = points;
  st.handReason = reason;
  st.pendingBet = null;
  if (
    st.betStep > 0 &&
    st.lastCallerSeat !== null &&
    teamOf(st.lastCallerSeat) === winnerTeam
  ) {
    const caller = st.seats[st.lastCallerSeat];
    if (caller) caller.trucosWon += 1;
  }
  if (st.scores[winnerTeam as 0 | 1] >= 12) {
    st.matchWinner = winnerTeam;
  }
  st.phase = "handEnd";
  st.phaseDueAt = now + 3200;
  st.botDueAt = 0;
}

/** Who takes the hand given trick results so far, or null if undecided. */
function decidedHandWinner(
  st: RoomState,
): { team: number; reason: string } | null {
  const r = st.trickResults;
  const wins = [0, 0];
  for (const x of r) if (x !== "tie") wins[x] = (wins[x] ?? 0) + 1;
  if ((wins[0] ?? 0) >= 2) return { team: 0, reason: "venceu duas vazas" };
  if ((wins[1] ?? 0) >= 2) return { team: 1, reason: "venceu duas vazas" };
  if (r.length >= 2) {
    const [a, b] = r;
    if (a === "tie" && b !== "tie" && b !== undefined)
      return { team: b, reason: "cangou na primeira, decidiu na segunda" };
    if (a !== "tie" && a !== undefined && b === "tie")
      return { team: a, reason: "cangou na segunda, valeu a primeira" };
  }
  if (r.length >= 3) {
    const [a] = r;
    if ((wins[0] ?? 0) !== (wins[1] ?? 0))
      return {
        team: (wins[0] ?? 0) > (wins[1] ?? 0) ? 0 : 1,
        reason: "venceu mais vazas",
      };
    if (a !== "tie" && a !== undefined)
      return { team: a, reason: "cangou na terceira, valeu a primeira" };
    return {
      team: teamOf(st.leader),
      reason: "cangou tudo! Valeu a mão de quem saiu",
    };
  }
  return null;
}

function resolveTrick(st: RoomState, now: number) {
  let bestSeat: number | null = null;
  let bestStrength = -1;
  let tied = false;
  for (const play of st.trick) {
    if (play.covered) continue;
    const s = strength(st, play.card);
    if (s > bestStrength) {
      bestStrength = s;
      bestSeat = play.seat;
      tied = false;
    } else if (s === bestStrength && bestSeat !== null) {
      if (teamOf(play.seat) !== teamOf(bestSeat)) tied = true;
    }
  }
  st.lastTrick = st.trick;
  st.trick = [];
  if (bestSeat === null || tied) {
    st.trickResults.push("tie");
    st.lastTrickWinnerSeat = null;
    pushEvent(st, -1, "CANGOU!", "info", now);
    // Leader stays: quem era mão continua saindo.
  } else {
    st.trickResults.push(teamOf(bestSeat));
    st.lastTrickWinnerSeat = bestSeat;
    st.leader = bestSeat;
    const winner = st.seats[bestSeat];
    if (winner && winner.kind === "bot" && Math.random() < 0.25) {
      pushEvent(
        st,
        bestSeat,
        ["Essa é minha!", "Segura essa!", "Vaza é minha!"][
          Math.floor(Math.random() * 3)
        ] ?? "Essa é minha!",
        "say",
        now,
      );
    }
  }
  const decided = decidedHandWinner(st);
  if (decided) {
    endHand(st, decided.team, handValue(st), decided.reason, now);
  } else {
    st.turn = st.leader;
    st.phase = "playing";
    st.botDueAt = 0;
  }
}

function playCardInternal(
  st: RoomState,
  seatIdx: number,
  cardIdx: number,
  covered: boolean,
  now: number,
) {
  const seat = st.seats[seatIdx];
  if (!seat) throw new Error("Jogador não está na mesa.");
  const card = seat.hand[cardIdx];
  if (!card) throw new Error("Carta inválida.");
  seat.hand.splice(cardIdx, 1);
  st.trick.push({ seat: seatIdx, card, covered });
  if (st.trick.length >= seatCount(st)) {
    st.phase = "trickEnd";
    st.phaseDueAt = now + 1600;
    st.botDueAt = 0;
  } else {
    st.turn = (seatIdx + 1) % seatCount(st);
    st.botDueAt = 0;
  }
}

function callBetInternal(st: RoomState, seatIdx: number, now: number) {
  const step = st.betStep + 1;
  st.pendingBet = { bySeat: seatIdx, turnSeat: st.turn, step, since: now };
  st.lastBetTeam = teamOf(seatIdx);
  st.lastCallerSeat = seatIdx;
  pushEvent(st, seatIdx, `${betLabel(st, step)}!`, "shout", now);
  st.botDueAt = 0;
}

function respondBetInternal(
  st: RoomState,
  seatIdx: number,
  response: "accept" | "run" | "raise",
  now: number,
) {
  const pending = st.pendingBet;
  if (!pending) throw new Error("Não há pedido de truco pendente.");
  const seat = st.seats[seatIdx];
  if (response === "run") {
    pushEvent(st, seatIdx, "CORRO!", "shout", now);
    const winner = teamOf(pending.bySeat);
    const points = ladder(st)[st.betStep] ?? 1;
    endHand(
      st,
      winner,
      points,
      `correu do ${betLabel(st, pending.step).toLowerCase()}`,
      now,
    );
    return;
  }
  if (seat) seat.trucosAccepted += 1;
  if (response === "accept") {
    st.betStep = pending.step;
    st.turn = pending.turnSeat;
    st.pendingBet = null;
    pushEvent(st, seatIdx, "DESCE!", "shout", now);
    st.botDueAt = 0;
    return;
  }
  // raise: accepts current step and proposes the next
  st.betStep = pending.step;
  const step = pending.step + 1;
  st.pendingBet = {
    bySeat: seatIdx,
    turnSeat: pending.turnSeat,
    step,
    since: now,
  };
  st.lastBetTeam = teamOf(seatIdx);
  st.lastCallerSeat = seatIdx;
  pushEvent(st, seatIdx, `${betLabel(st, step)}!`, "shout", now);
  st.botDueAt = 0;
}

function decideMao11Internal(
  st: RoomState,
  seatIdx: number,
  play: boolean,
  now: number,
) {
  if (play) {
    pushEvent(st, seatIdx, "VAMO JOGAR!", "shout", now);
    st.phase = "playing";
    st.turn = st.leader;
    st.botDueAt = 0;
  } else {
    pushEvent(st, seatIdx, "CORRO!", "shout", now);
    const other = st.specialTeam === 0 ? 1 : 0;
    endHand(
      st,
      other,
      st.variant === "paulista" ? 1 : 2,
      st.variant === "paulista"
        ? "correu da mão de onze"
        : "correu da mão de dez",
      now,
    );
  }
}

// ---------------------------------------------------------------- bots

/** Rough hand power: manilha ≈ 3+, a 3 ≈ 2.2, low cards ≈ 0.1-0.5. */
function cardPower(st: RoomState, card: Card): number {
  const s = strength(st, card);
  if (s >= 100) return 3 + (s - 100) * 0.35;
  return 0.1 + s * 0.23;
}

function handPower(st: RoomState, seatIdx: number): number {
  const seat = st.seats[seatIdx];
  if (!seat) return 0;
  const powers = seat.hand.map((c) => cardPower(st, c)).sort((a, b) => b - a);
  // Best card matters most, then the second.
  return (powers[0] ?? 0) * 1.2 + (powers[1] ?? 0) * 0.8 + (powers[2] ?? 0) * 0.4;
}

function teamPower(st: RoomState, seatIdx: number): number {
  let p = handPower(st, seatIdx);
  const partner = partnerOf(st, seatIdx);
  if (partner >= 0) {
    const partnerSeat = st.seats[partner];
    // Bots only "see" the partner's hand when the partner is also a bot
    // (they signal each other); with a human partner they estimate average.
    p +=
      partnerSeat && partnerSeat.kind === "bot"
        ? handPower(st, partner) * 0.75
        : 1.6;
  }
  const myWins = st.trickResults.filter((r) => r === teamOf(seatIdx)).length;
  const theirWins = st.trickResults.filter(
    (r) => r !== "tie" && r !== teamOf(seatIdx),
  ).length;
  p += myWins * 1.4 - theirWins * 1.4;
  return p;
}

const DIFF = {
  facil: { noise: 1.6, bluff: 0.02, mistake: 0.35, callAt: 5.2, acceptAt: 2.6 },
  medio: { noise: 0.8, bluff: 0.07, mistake: 0.12, callAt: 4.6, acceptAt: 3.1 },
  dificil: { noise: 0.35, bluff: 0.18, mistake: 0.03, callAt: 4.1, acceptAt: 3.4 },
} as const;

function botRespondBet(st: RoomState, seatIdx: number, now: number) {
  const d = DIFF[st.difficulty];
  const pending = st.pendingBet;
  if (!pending) return;
  const power = teamPower(st, seatIdx) + (Math.random() - 0.5) * 2 * d.noise;
  const proposed = ladder(st)[pending.step] ?? 12;
  const myScore = st.scores[teamOf(seatIdx)] ?? 0;
  const theirScore = st.scores[teamOf(seatIdx) === 0 ? 1 : 0] ?? 0;
  // Desperation: if running hands them the match pace, accept more.
  const desperation = theirScore + (ladder(st)[st.betStep] ?? 1) >= 12 ? 0.9 : 0;
  const canRaise = pending.step < 4 && st.special === "none";
  const bluffRaise =
    st.difficulty === "dificil" && Math.random() < d.bluff && canRaise;

  if ((power > d.acceptAt + 2.2 || bluffRaise) && canRaise) {
    respondBetInternal(st, seatIdx, "raise", now);
  } else if (
    power + desperation > d.acceptAt ||
    myScore + proposed >= 12 && power > d.acceptAt - 0.8
  ) {
    respondBetInternal(st, seatIdx, "accept", now);
    if (Math.random() < 0.3)
      pushChat(st, seatIdx, ["desce aí!", "pode vir!", "aceito, quero ver"][Math.floor(Math.random() * 3)] ?? "desce aí!", now);
  } else {
    respondBetInternal(st, seatIdx, "run", now);
  }
}

function botDecideMao11(st: RoomState, seatIdx: number, now: number) {
  const d = DIFF[st.difficulty];
  const power = teamPower(st, seatIdx) + (Math.random() - 0.5) * d.noise;
  decideMao11Internal(st, seatIdx, power > 3.4, now);
}

function botPlayTurn(st: RoomState, seatIdx: number, now: number) {
  const seat = st.seats[seatIdx];
  if (!seat || seat.hand.length === 0) return;
  const d = DIFF[st.difficulty];

  // Discreet manilha signal to a human partner (hard bots).
  const partner = partnerOf(st, seatIdx);
  if (
    st.difficulty === "dificil" &&
    partner >= 0 &&
    st.seats[partner]?.kind === "human" &&
    st.trickResults.length === 0 &&
    st.trick.length === 0 &&
    seat.hand.some((c) => isManilha(st, c)) &&
    Math.random() < 0.6
  ) {
    pushChat(st, seatIdx, "👀 tô bem servido, parceiro", now);
  }

  // Maybe call truco before playing.
  const canCall =
    st.special === "none" &&
    !st.pendingBet &&
    st.betStep < 4 &&
    st.lastBetTeam !== teamOf(seatIdx);
  if (canCall) {
    const power = teamPower(st, seatIdx) + (Math.random() - 0.5) * 2 * d.noise;
    const opponentWeak =
      st.trick.length > 0 &&
      st.trick.every(
        (p) => teamOf(p.seat) === teamOf(seatIdx) || p.covered || strength(st, p.card) < 5,
      );
    const bluff =
      Math.random() < d.bluff && (opponentWeak || st.trickResults.length > 0);
    const scorePressure =
      (st.scores[teamOf(seatIdx) === 0 ? 1 : 0] ?? 0) >= 9 && power > 3.4;
    if (power > d.callAt || bluff || scorePressure) {
      callBetInternal(st, seatIdx, now);
      if (bluff && Math.random() < 0.5)
        pushChat(st, seatIdx, "confia que eu tô monstro 😏", now);
      return;
    }
  }

  // Choose a card.
  const hand = seat.hand
    .map((card, idx) => ({ card, idx, s: strength(st, card) }))
    .sort((a, b) => a.s - b.s);
  const lowest = hand[0];
  const highest = hand[hand.length - 1];
  if (!lowest || !highest) return;

  const canCover = st.trickResults.length >= 1 && st.special !== "ferro";
  let choice = lowest;
  let covered = false;

  if (st.special === "ferro") {
    choice = hand[Math.floor(Math.random() * hand.length)] ?? lowest;
  } else if (Math.random() < d.mistake) {
    choice = hand[Math.floor(Math.random() * hand.length)] ?? lowest;
  } else if (st.trick.length === 0) {
    // Leading: strong hand leads high to pressure, weak hand leads low.
    const power = handPower(st, seatIdx);
    choice = power > 3.6 ? highest : (hand[Math.floor(hand.length / 2)] ?? lowest);
    if (st.difficulty === "dificil" && power < 1.6 && canCover && Math.random() < 0.4) {
      covered = true; // hide weakness
    }
  } else {
    const visible = st.trick.filter((p) => !p.covered);
    const best = visible.reduce<TrickPlay | null>(
      (acc, p) =>
        !acc || strength(st, p.card) > strength(st, acc.card) ? p : acc,
      null,
    );
    const partnerWinning =
      best !== null && partner >= 0 && best.seat === partner;
    const myTeamWinning =
      best !== null && teamOf(best.seat) === teamOf(seatIdx);
    const playersAfter = seatCount(st) - st.trick.length - 1;

    if (myTeamWinning && (partnerWinning || playersAfter === 0)) {
      // "Cama": partner is taking it — throw the lowest, maybe covered.
      choice = lowest;
      covered = canCover && st.difficulty !== "facil" && Math.random() < 0.55;
    } else if (best) {
      const bestStrength = strength(st, best.card);
      const winning = hand.filter((h) => h.s > bestStrength);
      const cheapestWin = winning[0];
      const partnerStillToPlay =
        partner >= 0 && !st.trick.some((p) => p.seat === partner);
      if (cheapestWin) {
        const expensive = cheapestWin.s >= 100 && bestStrength < 8;
        if (expensive && partnerStillToPlay && st.trickResults.length === 0) {
          choice = lowest; // save the manilha, partner may take it
        } else {
          choice = cheapestWin;
        }
      } else {
        choice = lowest;
        covered = canCover && st.difficulty === "dificil" && Math.random() < 0.5;
      }
    }
  }

  playCardInternal(st, seatIdx, choice.idx, covered, now);
}

/** Which seat must act next, if it's a bot (else null). */
function botActor(st: RoomState): number | null {
  if (st.phase === "mao11" && st.specialTeam !== null) {
    const teamSeats = st.seats
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s && s.team === st.specialTeam);
    if (teamSeats.some(({ s }) => s?.kind === "human")) return null;
    return teamSeats[0]?.i ?? null;
  }
  if (st.phase !== "playing") return null;
  if (st.pendingBet) {
    const respondingTeam = teamOf(st.pendingBet.bySeat) === 0 ? 1 : 0;
    const teamSeats = st.seats
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s && s.team === respondingTeam);
    // A human on the responding team decides; the bot partner waits.
    if (teamSeats.some(({ s }) => s?.kind === "human")) return null;
    // Prefer the bot right after the caller.
    const after = (st.pendingBet.bySeat + 1) % seatCount(st);
    if (st.seats[after]?.team === respondingTeam) return after;
    return teamSeats[0]?.i ?? null;
  }
  const turnSeat = st.seats[st.turn];
  return turnSeat && turnSeat.kind === "bot" ? st.turn : null;
}

function scheduleBot(st: RoomState, now: number) {
  // Only schedule when nothing is pending: rescheduling on every poll would
  // push the bot's turn forever into the future.
  if (st.botDueAt !== 0) return;
  if (botActor(st) !== null) {
    st.botDueAt = now + 800 + Math.random() * 700; // humanized 0.8–1.5s
  }
}

/** Drive timed transitions and due bot actions. Returns true if mutated. */
function advance(st: RoomState, now: number): boolean {
  const before = JSON.stringify(st);
  for (let i = 0; i < 60; i++) {
    if (st.phase === "dealing" && now >= st.phaseDueAt) {
      st.phase = st.special === "mao11" ? "mao11" : "playing";
      st.botDueAt = 0;
      continue;
    }
    if (st.phase === "trickEnd" && now >= st.phaseDueAt) {
      resolveTrick(st, now);
      continue;
    }
    if (st.phase === "handEnd" && now >= st.phaseDueAt) {
      if (st.matchWinner !== null) {
        st.phase = "matchEnd";
      } else {
        dealHand(st, now);
      }
      continue;
    }
    // Idle humans (>2min without polling) get a bot stand-in so the table
    // never stalls; they reclaim the seat by reopening the game.
    let converted = false;
    if (st.phase === "playing" || st.phase === "mao11") {
      st.seats.forEach((s, idx) => {
        if (
          s &&
          s.kind === "human" &&
          s.lastSeen > 0 &&
          now - s.lastSeen > 120_000
        ) {
          s.kind = "bot";
          s.idleBot = true;
          pushEvent(st, idx, `${s.name} saiu — bot assumiu o lugar`, "info", now);
          converted = true;
        }
      });
    }
    if (converted) {
      st.botDueAt = 0;
      continue;
    }
    scheduleBot(st, now);
    const actor = botActor(st);
    if (actor !== null && st.botDueAt > 0 && now >= st.botDueAt) {
      st.botDueAt = 0;
      if (st.phase === "mao11") botDecideMao11(st, actor, now);
      else if (st.pendingBet) botRespondBet(st, actor, now);
      else botPlayTurn(st, actor, now);
      continue;
    }
    break;
  }
  scheduleBot(st, now);
  st.updatedAt = now;
  return JSON.stringify(st) !== before;
}

// ---------------------------------------------------------------- storage

async function loadRoom(ctx: Ctx, code: string): Promise<RoomState> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.rooms)
    .where(eq(schema.rooms.code, code.toUpperCase()))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("Sala não encontrada. Confere o código aí.");
  return JSON.parse(row.state) as RoomState;
}

async function saveRoom(ctx: Ctx, st: RoomState) {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.rooms)
    .set({
      state: JSON.stringify(st),
      phase: st.phase,
      isPublic: st.isPublic ? 1 : 0,
      updatedAt: new Date(st.updatedAt),
    })
    .where(eq(schema.rooms.code, st.code));
}

async function recordStatsIfNeeded(ctx: Ctx, st: RoomState) {
  if (st.matchWinner === null || st.statsRecorded || !st.category) return;
  st.statsRecorded = true;
  const db = ctx.db<typeof schema>();
  for (const seat of st.seats) {
    if (!seat || !seat.playerKey) continue;
    const won = seat.team === st.matchWinner;
    const existing = await db
      .select()
      .from(schema.playerStats)
      .where(eq(schema.playerStats.playerKey, seat.playerKey))
      .limit(1);
    const prev = existing[0];
    const streak = won ? (prev?.streak ?? 0) + 1 : 0;
    const values = {
      playerKey: seat.playerKey,
      name: seat.name,
      games: (prev?.games ?? 0) + 1,
      winsBots: (prev?.winsBots ?? 0) + (won && st.category === "bots" ? 1 : 0),
      winsMixed:
        (prev?.winsMixed ?? 0) + (won && st.category === "mixed" ? 1 : 0),
      winsPvp: (prev?.winsPvp ?? 0) + (won && st.category === "pvp" ? 1 : 0),
      streak,
      bestStreak: Math.max(prev?.bestStreak ?? 0, streak),
      trucosWon: (prev?.trucosWon ?? 0) + seat.trucosWon,
      trucosAccepted: (prev?.trucosAccepted ?? 0) + seat.trucosAccepted,
      updatedAt: new Date(),
    };
    if (prev) {
      await db
        .update(schema.playerStats)
        .set(values)
        .where(eq(schema.playerStats.playerKey, seat.playerKey));
    } else {
      await db.insert(schema.playerStats).values(values);
    }
  }
}

/** Load, advance timers/bots, record stats, persist if anything changed. */
async function touchRoom(
  ctx: Ctx,
  code: string,
  playerKey: string,
  mutate?: (st: RoomState, mySeat: number, now: number) => void,
): Promise<{ st: RoomState; mySeat: number }> {
  const st = await loadRoom(ctx, code);
  const now = Date.now();
  const mySeat = st.seats.findIndex((s) => s && s.playerKey === playerKey);
  const me = mySeat >= 0 ? st.seats[mySeat] : null;
  if (me) {
    me.lastSeen = now;
    if (me.idleBot) {
      me.kind = "human";
      me.idleBot = false;
      st.botDueAt = 0;
    }
  }
  if (mutate) mutate(st, mySeat, now);
  advance(st, now);
  await recordStatsIfNeeded(ctx, st);
  await saveRoom(ctx, st);
  ctx.invalidateQueries();
  return { st, mySeat };
}

// ---------------------------------------------------------------- view

const cardSchema = z.object({ r: z.string(), s: z.string() });

const viewSchema = z.object({
  code: z.string(),
  variant: z.enum(["paulista", "mineiro"]),
  mode: z.enum(["1v1", "2v2"]),
  difficulty: z.enum(["facil", "medio", "dificil"]),
  fillBots: z.boolean(),
  isPublic: z.boolean(),
  phase: z.enum([
    "lobby",
    "dealing",
    "mao11",
    "playing",
    "trickEnd",
    "handEnd",
    "matchEnd",
  ]),
  mySeat: z.number(),
  isHost: z.boolean(),
  seats: z.array(
    z
      .object({
        name: z.string(),
        kind: z.enum(["human", "bot"]),
        team: z.number(),
        cardCount: z.number(),
        idleBot: z.boolean(),
      })
      .nullable(),
  ),
  myHand: z.array(cardSchema).nullable(), // null during mão de ferro (blind)
  myHandCount: z.number(),
  partnerHand: z.array(cardSchema).nullable(), // mão de onze/dez only
  scores: z.tuple([z.number(), z.number()]),
  dealer: z.number(),
  leader: z.number(),
  turn: z.number(),
  vira: cardSchema.nullable(),
  manilhaRank: z.string().nullable(),
  handValue: z.number(),
  betStep: z.number(),
  ladder: z.array(z.number()),
  betLabels: z.array(z.string()),
  lastBetTeam: z.number().nullable(),
  pendingBet: z
    .object({ bySeat: z.number(), turnSeat: z.number(), step: z.number() })
    .nullable(),
  trick: z.array(
    z.object({
      seat: z.number(),
      card: cardSchema.nullable(), // null when covered by someone else
      covered: z.boolean(),
    }),
  ),
  lastTrickWinnerSeat: z.number().nullable(),
  trickResults: z.array(z.union([z.number(), z.literal("tie")])),
  special: z.enum(["none", "mao11", "ferro"]),
  specialTeam: z.number().nullable(),
  handNumber: z.number(),
  handWinner: z.number().nullable(),
  handPoints: z.number(),
  handReason: z.string(),
  matchWinner: z.number().nullable(),
  category: z.enum(["bots", "mixed", "pvp"]).nullable(),
  events: z.array(
    z.object({
      id: z.number(),
      seat: z.number(),
      text: z.string(),
      kind: z.enum(["shout", "say", "info"]),
      at: z.number(),
    }),
  ),
  chat: z.array(
    z.object({
      id: z.number(),
      seat: z.number(),
      name: z.string(),
      text: z.string(),
      at: z.number(),
    }),
  ),
  serverNow: z.number(),
});

type RoomView = z.infer<typeof viewSchema>;

function buildView(st: RoomState, mySeat: number, playerKey: string): RoomView {
  const me = mySeat >= 0 ? st.seats[mySeat] : null;
  const blind = st.special === "ferro" && st.phase !== "handEnd" && st.phase !== "matchEnd";
  const partner = mySeat >= 0 ? partnerOf(st, mySeat) : -1;
  const showPartner =
    st.special === "mao11" &&
    me !== null &&
    me !== undefined &&
    st.specialTeam === me.team &&
    partner >= 0;
  return {
    code: st.code,
    variant: st.variant,
    mode: st.mode,
    difficulty: st.difficulty,
    fillBots: st.fillBots,
    isPublic: st.isPublic,
    phase: st.phase,
    mySeat,
    isHost: st.hostKey === playerKey,
    seats: st.seats.map((s) =>
      s
        ? {
            name: s.name,
            kind: s.kind,
            team: s.team,
            cardCount: s.hand.length,
            idleBot: s.idleBot,
          }
        : null,
    ),
    myHand: me && !blind ? me.hand : null,
    myHandCount: me ? me.hand.length : 0,
    partnerHand: showPartner ? (st.seats[partner]?.hand ?? null) : null,
    scores: st.scores,
    dealer: st.dealer,
    leader: st.leader,
    turn: st.turn,
    vira: st.vira,
    manilhaRank: manilhaRank(st),
    handValue: handValue(st),
    betStep: st.betStep,
    ladder: ladder(st),
    betLabels: BET_LABELS[st.variant],
    lastBetTeam: st.lastBetTeam,
    pendingBet: st.pendingBet
      ? {
          bySeat: st.pendingBet.bySeat,
          turnSeat: st.pendingBet.turnSeat,
          step: st.pendingBet.step,
        }
      : null,
    trick: st.trick.map((p) => ({
      seat: p.seat,
      card: p.covered && p.seat !== mySeat ? null : p.card,
      covered: p.covered,
    })),
    lastTrickWinnerSeat: st.lastTrickWinnerSeat,
    trickResults: st.trickResults,
    special: st.special,
    specialTeam: st.specialTeam,
    handNumber: st.handNumber,
    handWinner: st.handWinner,
    handPoints: st.handPoints,
    handReason: st.handReason,
    matchWinner: st.matchWinner,
    category: st.category,
    events: st.events.slice(-14),
    chat: st.chat.slice(-30),
    serverNow: Date.now(),
  };
}

// ---------------------------------------------------------------- actions

const playerKeySchema = z.string().min(8).max(64);
const nameSchema = z.string().trim().min(1).max(24);
const codeSchema = z.string().trim().min(4).max(8);

function requireSeat(mySeat: number): number {
  if (mySeat < 0) throw new Error("Você não está sentado nessa mesa.");
  return mySeat;
}

export const Actions = {
  createRoom: defineAction({
    description:
      "Creates a truco room (Paulista or Mineiro, 1v1 or 2v2) and seats the creator; quickStart fills bots and deals immediately for solo play.",
    request: z.object({
      name: nameSchema,
      playerKey: playerKeySchema,
      variant: z.enum(["paulista", "mineiro"]),
      mode: z.enum(["1v1", "2v2"]),
      difficulty: z.enum(["facil", "medio", "dificil"]),
      fillBots: z.boolean(),
      isPublic: z.boolean(),
      quickStart: z.boolean(),
    }),
    response: z.object({ code: z.string(), room: viewSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      // Opportunistic cleanup of day-old rooms.
      await db
        .delete(schema.rooms)
        .where(lt(schema.rooms.updatedAt, new Date(now - 24 * 3600_000)));

      let code = "";
      for (let attempt = 0; attempt < 20 && !code; attempt++) {
        const candidate = Array.from(
          { length: 4 },
          () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)],
        ).join("");
        const clash = await db
          .select({ code: schema.rooms.code })
          .from(schema.rooms)
          .where(eq(schema.rooms.code, candidate))
          .limit(1);
        if (clash.length === 0) code = candidate;
      }
      if (!code) throw new Error("Não consegui criar a sala agora. Tenta de novo.");

      const n = args.mode === "1v1" ? 2 : 4;
      const st: RoomState = {
        code,
        variant: args.variant,
        mode: args.mode,
        difficulty: args.difficulty,
        fillBots: args.fillBots || args.quickStart,
        isPublic: args.isPublic && !args.quickStart,
        hostKey: args.playerKey,
        phase: "lobby",
        seats: Array.from({ length: n }, () => null),
        scores: [0, 0],
        dealer: 0,
        leader: 0,
        turn: 0,
        vira: null,
        betStep: 0,
        lastBetTeam: null,
        lastCallerSeat: null,
        pendingBet: null,
        trick: [],
        lastTrick: [],
        lastTrickWinnerSeat: null,
        trickResults: [],
        special: "none",
        specialTeam: null,
        handNumber: 0,
        handWinner: null,
        handPoints: 0,
        handReason: "",
        matchWinner: null,
        category: null,
        statsRecorded: false,
        events: [],
        chat: [],
        seq: 0,
        botDueAt: 0,
        phaseDueAt: 0,
        createdAt: now,
        updatedAt: now,
      };
      st.seats[0] = {
        kind: "human",
        name: args.name,
        playerKey: args.playerKey,
        team: 0,
        hand: [],
        lastSeen: now,
        idleBot: false,
        trucosWon: 0,
        trucosAccepted: 0,
      };
      if (args.quickStart) startMatch(st, now);
      advance(st, now);
      await db.insert(schema.rooms).values({
        code,
        state: JSON.stringify(st),
        isPublic: st.isPublic ? 1 : 0,
        phase: st.phase,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      });
      ctx.invalidateQueries();
      return { code, room: buildView(st, 0, args.playerKey) };
    },
  }),

  joinRoom: defineAction({
    description:
      "Joins a room by its 4-letter code, taking the first free seat (or reclaiming your seat if you were already in).",
    request: z.object({
      code: codeSchema,
      name: nameSchema,
      playerKey: playerKeySchema,
    }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
        (state, seat, now) => {
          if (seat >= 0) return; // already seated / rejoining
          if (state.phase !== "lobby")
            throw new Error("A partida dessa sala já começou.");
          const free = state.seats.findIndex((s) => !s);
          if (free < 0) throw new Error("Essa mesa já está cheia.");
          state.seats[free] = {
            kind: "human",
            name: args.name,
            playerKey: args.playerKey,
            team: teamOf(free),
            hand: [],
            lastSeen: now,
            idleBot: false,
            trucosWon: 0,
            trucosAccepted: 0,
          };
          pushEvent(state, free, `${args.name} sentou na mesa!`, "info", now);
        },
      );
      const seat =
        mySeat >= 0
          ? mySeat
          : st.seats.findIndex((s) => s && s.playerKey === args.playerKey);
      return { room: buildView(st, seat, args.playerKey) };
    },
  }),

  getRoom: defineAction({
    description:
      "Returns the current room view for this player (own hand visible, others hidden) and advances bot turns and timers.",
    request: z.object({ code: codeSchema, playerKey: playerKeySchema }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
      );
      return { room: buildView(st, mySeat, args.playerKey) };
    },
  }),

  listPublicRooms: defineAction({
    description: "Lists public rooms still in the lobby, newest first.",
    request: z.object({}),
    response: z.object({
      rooms: z.array(
        z.object({
          code: z.string(),
          variant: z.enum(["paulista", "mineiro"]),
          mode: z.enum(["1v1", "2v2"]),
          difficulty: z.enum(["facil", "medio", "dificil"]),
          fillBots: z.boolean(),
          seatsTaken: z.number(),
          seatsTotal: z.number(),
          hostName: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.rooms)
        .where(
          and(
            eq(schema.rooms.isPublic, 1),
            eq(schema.rooms.phase, "lobby"),
          ),
        )
        .orderBy(desc(schema.rooms.updatedAt))
        .limit(20);
      const rooms = rows.flatMap((row) => {
        try {
          const st = JSON.parse(row.state) as RoomState;
          if (Date.now() - st.updatedAt > 30 * 60_000) return [];
          const host = st.seats.find((s) => s && s.playerKey === st.hostKey);
          return [
            {
              code: st.code,
              variant: st.variant,
              mode: st.mode,
              difficulty: st.difficulty,
              fillBots: st.fillBots,
              seatsTaken: st.seats.filter(Boolean).length,
              seatsTotal: st.seats.length,
              hostName: host?.name ?? "Alguém",
            },
          ];
        } catch {
          return [];
        }
      });
      return { rooms };
    },
  }),

  startMatch: defineAction({
    description:
      "Host starts the match from the lobby, filling empty seats with bots when the room allows it.",
    request: z.object({ code: codeSchema, playerKey: playerKeySchema }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
        (state, _seat, now) => {
          if (state.hostKey !== args.playerKey && state.phase === "lobby")
            throw new Error("Só quem criou a sala pode começar.");
          if (state.phase !== "lobby" && state.phase !== "matchEnd")
            throw new Error("A partida já está rolando.");
          startMatch(state, now);
        },
      );
      return { room: buildView(st, mySeat, args.playerKey) };
    },
  }),

  playCard: defineAction({
    description:
      "Plays one of your cards by index, optionally covered (allowed from the second trick on).",
    request: z.object({
      code: codeSchema,
      playerKey: playerKeySchema,
      cardIndex: z.number().int().min(0).max(2),
      covered: z.boolean(),
    }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
        (state, seat, now) => {
          requireSeat(seat);
          if (state.phase !== "playing")
            throw new Error("Não é hora de jogar carta.");
          if (state.pendingBet)
            throw new Error("Responde o truco primeiro!");
          if (state.turn !== seat) throw new Error("Não é sua vez.");
          if (args.covered && state.trickResults.length < 1)
            throw new Error("Carta coberta só da segunda vaza pra frente.");
          if (args.covered && state.special === "ferro")
            throw new Error("Na mão de ferro a carta vai aberta.");
          playCardInternal(state, seat, args.cardIndex, args.covered, now);
        },
      );
      return { room: buildView(st, mySeat, args.playerKey) };
    },
  }),

  callBet: defineAction({
    description:
      "Shouts the next bet step (TRUCO, SEIS, NOVE/DEZ or DOZE) on your turn, before playing your card.",
    request: z.object({ code: codeSchema, playerKey: playerKeySchema }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
        (state, seat, now) => {
          requireSeat(seat);
          if (state.phase !== "playing" || state.pendingBet)
            throw new Error("Não dá pra pedir agora.");
          if (state.turn !== seat)
            throw new Error("Só pede truco na sua vez de jogar.");
          if (state.special !== "none")
            throw new Error("Na mão especial não tem truco!");
          if (state.betStep >= 4) throw new Error("Já está no doze!");
          if (state.lastBetTeam === teamOf(seat))
            throw new Error("Seu time fez o último pedido. Espera o outro lado.");
          callBetInternal(state, seat, now);
        },
      );
      return { room: buildView(st, mySeat, args.playerKey) };
    },
  }),

  respondBet: defineAction({
    description:
      "Responds to a pending truco/seis/nove/doze call: accept (DESCE), run (CORRO) or raise to the next step.",
    request: z.object({
      code: codeSchema,
      playerKey: playerKeySchema,
      response: z.enum(["accept", "run", "raise"]),
    }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
        (state, seat, now) => {
          requireSeat(seat);
          if (!state.pendingBet) throw new Error("Não há pedido pendente.");
          if (teamOf(seat) === teamOf(state.pendingBet.bySeat))
            throw new Error("Quem responde é o outro time.");
          if (args.response === "raise" && state.pendingBet.step >= 4)
            throw new Error("Não dá pra aumentar além do doze.");
          respondBetInternal(state, seat, args.response, now);
        },
      );
      return { room: buildView(st, mySeat, args.playerKey) };
    },
  }),

  decideSpecialHand: defineAction({
    description:
      "Decides the mão de onze (Paulista) / mão de dez (Mineiro): play for the bigger value or run and give the opponent the small value.",
    request: z.object({
      code: codeSchema,
      playerKey: playerKeySchema,
      play: z.boolean(),
    }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
        (state, seat, now) => {
          requireSeat(seat);
          if (state.phase !== "mao11")
            throw new Error("Não é mão especial agora.");
          if (teamOf(seat) !== state.specialTeam)
            throw new Error("Quem decide é o time da mão especial.");
          decideMao11Internal(state, seat, args.play, now);
        },
      );
      return { room: buildView(st, mySeat, args.playerKey) };
    },
  }),

  sendChat: defineAction({
    description: "Sends a quick taunt or chat message to the table.",
    request: z.object({
      code: codeSchema,
      playerKey: playerKeySchema,
      text: z.string().trim().min(1).max(80),
    }),
    response: z.object({ room: viewSchema }),
    async handler(ctx, args) {
      const { st, mySeat } = await touchRoom(
        ctx,
        args.code.toUpperCase(),
        args.playerKey,
        (state, seat, now) => {
          requireSeat(seat);
          pushChat(state, seat, args.text, now);
          pushEvent(state, seat, args.text, "say", now);
        },
      );
      return { room: buildView(st, mySeat, args.playerKey) };
    },
  }),

  leaveRoom: defineAction({
    description:
      "Leaves the room; mid-match a bot takes your seat so the table keeps playing.",
    request: z.object({ code: codeSchema, playerKey: playerKeySchema }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const st = await loadRoom(ctx, args.code.toUpperCase());
      const now = Date.now();
      const seatIdx = st.seats.findIndex(
        (s) => s && s.playerKey === args.playerKey,
      );
      if (seatIdx >= 0) {
        const seat = st.seats[seatIdx];
        if (st.phase === "lobby") {
          st.seats[seatIdx] = null;
          if (st.hostKey === args.playerKey) {
            const nextHost = st.seats.find((s) => s && s.playerKey);
            if (nextHost?.playerKey) st.hostKey = nextHost.playerKey;
          }
        } else if (seat) {
          seat.kind = "bot";
          seat.playerKey = null;
          seat.idleBot = false;
          pushEvent(st, seatIdx, `${seat.name} saiu — bot assumiu`, "info", now);
          st.botDueAt = 0;
        }
      }
      const humansLeft = st.seats.some((s) => s && s.playerKey);
      if (!humansLeft) {
        await db.delete(schema.rooms).where(eq(schema.rooms.code, st.code));
      } else {
        advance(st, now);
        await recordStatsIfNeeded(ctx, st);
        await saveRoom(ctx, st);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getStats: defineAction({
    description:
      "Returns the persistent profile stats for this player: wins vs bots, mixed and PvP, games, win streak and truco counters.",
    request: z.object({ playerKey: playerKeySchema }),
    response: z.object({
      stats: z
        .object({
          name: z.string(),
          games: z.number(),
          winsBots: z.number(),
          winsMixed: z.number(),
          winsPvp: z.number(),
          streak: z.number(),
          bestStreak: z.number(),
          trucosWon: z.number(),
          trucosAccepted: z.number(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.playerStats)
        .where(eq(schema.playerStats.playerKey, args.playerKey))
        .limit(1);
      const row = rows[0];
      if (!row) return { stats: null };
      return {
        stats: {
          name: row.name,
          games: row.games,
          winsBots: row.winsBots,
          winsMixed: row.winsMixed,
          winsPvp: row.winsPvp,
          streak: row.streak,
          bestStreak: row.bestStreak,
          trucosWon: row.trucosWon,
          trucosAccepted: row.trucosAccepted,
        },
      };
    },
  }),
} satisfies ActionsModule;
