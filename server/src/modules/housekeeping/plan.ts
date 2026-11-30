/** Pure balancing of the housekeeping plan (unit-tested without a database). */

export type PlanTaskType = 'CHECKOUT' | 'STAYOVER';

export interface PlanCandidate {
  roomId: string;
  number: string;
  floor: string | null;
  type: PlanTaskType;
  minutes: number;
  /** Lower first: turnarounds, then arrivals, then plain departures, then stay-overs. */
  rank: number;
}

export interface AgentState {
  id: string;
  /** Minutes already planned for this agent (tasks kept as is). */
  load: number;
  floors: string[];
}

export interface Assignment {
  roomId: string;
  type: PlanTaskType;
  agentId: string;
  minutes: number;
  sortOrder: number;
}

export interface BalanceResult {
  assignments: Assignment[];
  loads: Record<string, number>;
  /** Agents whose total exceeds the ceiling (0 = no ceiling). */
  overloaded: string[];
}

/** Affinity bonus (minutes): an agent already on a floor is preferred for that floor. */
const FLOOR_AFFINITY = 5;

/**
 * Greedy longest-first balancing: each task goes to the agent with the lowest load (a small bonus
 * keeps floors together), then every agent's list is ordered by priority, floor and number.
 */
export function balanceAssignments(
  candidates: readonly PlanCandidate[],
  agents: readonly AgentState[],
  maxMinutesPerAgent = 0,
): BalanceResult {
  if (!agents.length) throw new Error('At least one agent is required');
  const state = agents.map((a) => ({
    ...a,
    floors: new Set(a.floors),
    tasks: [] as PlanCandidate[],
  }));
  const byLoad = [...candidates].sort(
    (a, b) => b.minutes - a.minutes || a.rank - b.rank || a.number.localeCompare(b.number),
  );
  for (const c of byLoad) {
    let best = state[0]!;
    let bestScore = Infinity;
    for (const s of state) {
      const score = s.load - (c.floor !== null && s.floors.has(c.floor) ? FLOOR_AFFINITY : 0);
      if (score < bestScore) {
        best = s;
        bestScore = score;
      }
    }
    best.tasks.push(c);
    best.load += c.minutes;
    if (c.floor !== null) best.floors.add(c.floor);
  }
  const assignments: Assignment[] = [];
  const loads: Record<string, number> = {};
  const overloaded: string[] = [];
  for (const s of state) {
    loads[s.id] = s.load;
    if (maxMinutesPerAgent > 0 && s.load > maxMinutesPerAgent) overloaded.push(s.id);
    s.tasks
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          (a.floor ?? '').localeCompare(b.floor ?? '') ||
          a.number.localeCompare(b.number, undefined, { numeric: true }),
      )
      .forEach((t, i) =>
        assignments.push({
          roomId: t.roomId,
          type: t.type,
          agentId: s.id,
          minutes: t.minutes,
          sortOrder: i,
        }),
      );
  }
  return { assignments, loads, overloaded };
}

export type RoomPriority = 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW';

/** Priority of a room on the board: turnaround > arrival > departure > stay-over. */
export function roomPriority(o: {
  departureToday: boolean;
  arrivalToday: boolean;
  needsCleaning: boolean;
}): RoomPriority {
  if (o.departureToday && o.arrivalToday) return 'URGENT';
  if (o.arrivalToday && o.needsCleaning) return 'HIGH';
  if (o.departureToday) return 'NORMAL';
  return 'LOW';
}

export const PRIORITY_RANK: Record<RoomPriority, number> = {
  URGENT: 0,
  HIGH: 1,
  NORMAL: 2,
  LOW: 3,
};
