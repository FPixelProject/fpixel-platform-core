import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabasePool } from "../../db/mariadb.js";
import type { RedisClient } from "../../db/redis.js";
import type { PlayerPresence, PresenceStore } from "../presence/presence.service.js";

const PARTY_TTL_SECONDS = 6 * 60 * 60; // 6 hours
const MAX_PARTY_SIZE = 8;

const PARTY_KEY_PREFIX = "fpixel:party:id:";
const USER_PARTY_KEY_PREFIX = "fpixel:party:user:";
const USER_INVITES_KEY_PREFIX = "fpixel:party:invites:";

interface StoredParty {
  party_id: string;
  leader_uuid: string;
  member_uuids: string[];
  invited_uuids: string[];
  created_at: string;
  updated_at: string;
}

interface AccountLookupRow {
  fpixel_uuid: string;
  username: string;
  email: string;
  rank_id: string | null;
  rank_weight: number | string | null;
}

export interface PartyMemberView {
  fpixel_uuid: string;
  username: string | null;
  rank_id: string | null;
  rank_weight: number | null;
  migrated: boolean;
  is_leader: boolean;
  presence?: PlayerPresence;
}

export interface PartyInviteView {
  fpixel_uuid: string;
  username: string | null;
  rank_id: string | null;
  rank_weight: number | null;
  migrated: boolean;
}

export interface PartyStateView {
  party_id: string;
  leader_uuid: string;
  max_members: number;
  members: PartyMemberView[];
  pending_invites: PartyInviteView[];
  created_at: string;
  updated_at: string;
}

export interface PartyIncomingInviteView {
  party_id: string;
  leader_uuid: string;
  leader_username: string | null;
  leader_rank_id: string | null;
  leader_migrated: boolean;
  member_count: number;
  max_members: number;
  updated_at: string;
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  if (Array.isArray(result)) {
    return result as T[];
  }
  return [];
}

async function lookupUsers(
  db: DatabasePool,
  uuids: string[],
): Promise<Map<string, AccountLookupRow>> {
  const unique = Array.from(new Set(uuids.filter(Boolean)));
  const map = new Map<string, AccountLookupRow>();
  if (unique.length === 0) {
    return map;
  }
  const placeholders = unique.map(() => "?").join(", ");
  const result = await db.query<AccountLookupRow>(
    `SELECT a.fpixel_uuid, a.username, a.email, p.rank_id, p.rank_weight
       FROM fpixel_accounts a
       LEFT JOIN player_profiles_v3 p ON p.fpixel_uuid = a.fpixel_uuid
      WHERE a.fpixel_uuid IN (${placeholders})`,
    unique,
  );
  for (const row of extractRows<AccountLookupRow>(result)) {
    map.set(row.fpixel_uuid, row);
  }
  return map;
}

async function findAccountByTarget(
  db: DatabasePool,
  targetUuid?: string,
  identifier?: string,
): Promise<AccountLookupRow | null> {
  const uuid = targetUuid?.trim();
  const ident = identifier?.trim();
  if (uuid) {
    const result = await db.query<AccountLookupRow>(
      `SELECT a.fpixel_uuid, a.username, a.email, p.rank_id, p.rank_weight
         FROM fpixel_accounts a
         LEFT JOIN player_profiles_v3 p ON p.fpixel_uuid = a.fpixel_uuid
        WHERE a.fpixel_uuid = ?
        LIMIT 1`,
      [uuid],
    );
    return extractRows<AccountLookupRow>(result)[0] ?? null;
  }
  if (!ident) {
    return null;
  }
  const result = await db.query<AccountLookupRow>(
    `SELECT a.fpixel_uuid, a.username, a.email, p.rank_id, p.rank_weight
       FROM fpixel_accounts a
       LEFT JOIN player_profiles_v3 p ON p.fpixel_uuid = a.fpixel_uuid
      WHERE a.fpixel_uuid = ? OR LOWER(a.username) = LOWER(?)
      LIMIT 1`,
    [ident, ident],
  );
  return extractRows<AccountLookupRow>(result)[0] ?? null;
}

function isMigrated(row?: AccountLookupRow): boolean {
  return Boolean(row && row.email && !row.email.toLowerCase().endsWith("@fpixel.local"));
}

export function registerPartyRoutes(
  app: FastifyInstance,
  db: DatabasePool,
  redis: RedisClient | undefined,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  presenceStore?: PresenceStore,
): void {
  // In-memory fallback only if Redis is absent (e.g. unit tests without Redis)
  const memoryStore = new Map<string, string>();

  async function storeGet(key: string): Promise<string | null> {
    if (redis) {
      return redis.get(key);
    }
    return memoryStore.get(key) ?? null;
  }

  async function storeSet(key: string, value: string): Promise<void> {
    if (redis) {
      await redis.set(key, value, "EX", PARTY_TTL_SECONDS);
    } else {
      memoryStore.set(key, value);
    }
  }

  async function storeDel(...keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    if (redis) {
      await redis.del(...keys);
    } else {
      for (const k of keys) {
        memoryStore.delete(k);
      }
    }
  }

  async function getParty(partyId: string): Promise<StoredParty | null> {
    const raw = await storeGet(`${PARTY_KEY_PREFIX}${partyId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredParty;
    } catch {
      return null;
    }
  }

  async function saveParty(party: StoredParty): Promise<void> {
    party.updated_at = new Date().toISOString();
    await storeSet(`${PARTY_KEY_PREFIX}${party.party_id}`, JSON.stringify(party));
  }

  async function deleteParty(party: StoredParty): Promise<void> {
    const keys = [
      `${PARTY_KEY_PREFIX}${party.party_id}`,
      ...party.member_uuids.map((u) => `${USER_PARTY_KEY_PREFIX}${u}`),
    ];
    await storeDel(...keys);
    for (const invUuid of party.invited_uuids) {
      await removeUserInvite(invUuid, party.party_id);
    }
  }

  async function getUserParty(userUuid: string): Promise<StoredParty | null> {
    const partyId = await storeGet(`${USER_PARTY_KEY_PREFIX}${userUuid}`);
    if (!partyId) return null;
    const party = await getParty(partyId);
    if (!party || !party.member_uuids.includes(userUuid)) {
      await storeDel(`${USER_PARTY_KEY_PREFIX}${userUuid}`);
      return null;
    }
    return party;
  }

  async function getUserInviteIds(userUuid: string): Promise<string[]> {
    const raw = await storeGet(`${USER_INVITES_KEY_PREFIX}${userUuid}`);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  }

  async function addUserInvite(userUuid: string, partyId: string): Promise<void> {
    const existing = await getUserInviteIds(userUuid);
    if (!existing.includes(partyId)) {
      existing.push(partyId);
      await storeSet(`${USER_INVITES_KEY_PREFIX}${userUuid}`, JSON.stringify(existing));
    }
  }

  async function removeUserInvite(userUuid: string, partyId: string): Promise<void> {
    const existing = await getUserInviteIds(userUuid);
    const next = existing.filter((id) => id !== partyId);
    if (next.length === 0) {
      await storeDel(`${USER_INVITES_KEY_PREFIX}${userUuid}`);
    } else {
      await storeSet(`${USER_INVITES_KEY_PREFIX}${userUuid}`, JSON.stringify(next));
    }
  }

  async function buildPartyView(party: StoredParty | null): Promise<PartyStateView | null> {
    if (!party) return null;
    const allUuids = [...party.member_uuids, ...party.invited_uuids];
    const lookup = await lookupUsers(db, allUuids);
    const presenceMap = presenceStore
      ? await presenceStore.getPresenceMany(party.member_uuids)
      : undefined;

    const members: PartyMemberView[] = party.member_uuids.map((uuid) => {
      const u = lookup.get(uuid);
      return {
        fpixel_uuid: uuid,
        username: u?.username ?? null,
        rank_id: u?.rank_id ?? null,
        rank_weight:
          u?.rank_weight !== null && u?.rank_weight !== undefined ? Number(u.rank_weight) : null,
        migrated: isMigrated(u),
        is_leader: uuid === party.leader_uuid,
        ...(presenceMap ? { presence: presenceMap.get(uuid) } : {}),
      };
    });

    const pending_invites: PartyInviteView[] = party.invited_uuids.map((uuid) => {
      const u = lookup.get(uuid);
      return {
        fpixel_uuid: uuid,
        username: u?.username ?? null,
        rank_id: u?.rank_id ?? null,
        rank_weight:
          u?.rank_weight !== null && u?.rank_weight !== undefined ? Number(u.rank_weight) : null,
        migrated: isMigrated(u),
      };
    });

    return {
      party_id: party.party_id,
      leader_uuid: party.leader_uuid,
      max_members: MAX_PARTY_SIZE,
      members,
      pending_invites,
      created_at: party.created_at,
      updated_at: party.updated_at,
    };
  }

  async function buildIncomingInvites(userUuid: string): Promise<PartyIncomingInviteView[]> {
    const ids = await getUserInviteIds(userUuid);
    if (ids.length === 0) return [];

    const validParties: StoredParty[] = [];
    const staleIds: string[] = [];
    for (const id of ids) {
      const party = await getParty(id);
      if (!party || !party.invited_uuids.includes(userUuid)) {
        staleIds.push(id);
      } else {
        validParties.push(party);
      }
    }
    if (staleIds.length > 0) {
      const remaining = ids.filter((id) => !staleIds.includes(id));
      if (remaining.length === 0) {
        await storeDel(`${USER_INVITES_KEY_PREFIX}${userUuid}`);
      } else {
        await storeSet(`${USER_INVITES_KEY_PREFIX}${userUuid}`, JSON.stringify(remaining));
      }
    }

    const leaderLookup = await lookupUsers(
      db,
      validParties.map((p) => p.leader_uuid),
    );
    return validParties.map((party) => {
      const leader = leaderLookup.get(party.leader_uuid);
      return {
        party_id: party.party_id,
        leader_uuid: party.leader_uuid,
        leader_username: leader?.username ?? null,
        leader_rank_id: leader?.rank_id ?? null,
        leader_migrated: isMigrated(leader),
        member_count: party.member_uuids.length,
        max_members: MAX_PARTY_SIZE,
        updated_at: party.updated_at,
      };
    });
  }

  async function removeMemberFromCurrentParty(userUuid: string): Promise<void> {
    const party = await getUserParty(userUuid);
    if (!party) return;

    await storeDel(`${USER_PARTY_KEY_PREFIX}${userUuid}`);
    party.member_uuids = party.member_uuids.filter((u) => u !== userUuid);
    if (party.member_uuids.length === 0) {
      await deleteParty(party);
      return;
    }
    if (party.leader_uuid === userUuid) {
      party.leader_uuid = party.member_uuids[0]!;
    }
    await saveParty(party);
  }

  app.get("/party", { preHandler: [authenticate] }, async (request, reply) => {
    const userUuid = request.authUser!.fpixel_uuid;
    const party = await getUserParty(userUuid);
    const [partyView, incoming_invites] = await Promise.all([
      buildPartyView(party),
      buildIncomingInvites(userUuid),
    ]);
    return reply.status(200).send({
      party: partyView,
      incoming_invites,
    });
  });

  app.post("/party/invite", { preHandler: [authenticate] }, async (request, reply) => {
    const callerUuid = request.authUser!.fpixel_uuid;
    const body = (request.body ?? {}) as { target_uuid?: string; identifier?: string };
    const target = await findAccountByTarget(db, body.target_uuid, body.identifier);
    if (!target) {
      return reply.status(404).send({
        error: "NOT_FOUND",
        message: "Target player not found.",
      });
    }
    if (target.fpixel_uuid === callerUuid) {
      return reply.status(400).send({
        error: "VALIDATION_ERROR",
        message: "You cannot invite yourself to a party.",
      });
    }

    if (presenceStore) {
      const targetPresence = await presenceStore.getPresence(target.fpixel_uuid);
      if (!targetPresence.online) {
        return reply.status(409).send({
          error: "PLAYER_OFFLINE",
          message: "That player is currently offline and cannot be invited to a party.",
        });
      }
    }

    let party = await getUserParty(callerUuid);
    if (!party) {
      const now = new Date().toISOString();
      party = {
        party_id: crypto.randomUUID(),
        leader_uuid: callerUuid,
        member_uuids: [callerUuid],
        invited_uuids: [],
        created_at: now,
        updated_at: now,
      };
      await storeSet(`${USER_PARTY_KEY_PREFIX}${callerUuid}`, party.party_id);
    } else if (party.leader_uuid !== callerUuid) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "Only the party leader can invite players.",
      });
    }

    if (party.member_uuids.includes(target.fpixel_uuid)) {
      return reply.status(200).send({
        party: await buildPartyView(party),
        already_member: true,
      });
    }
    if (party.member_uuids.length >= MAX_PARTY_SIZE) {
      return reply.status(409).send({
        error: "PARTY_FULL",
        message: `Party is full (max ${MAX_PARTY_SIZE} players).`,
      });
    }

    if (!party.invited_uuids.includes(target.fpixel_uuid)) {
      party.invited_uuids.push(target.fpixel_uuid);
    }
    await saveParty(party);
    await addUserInvite(target.fpixel_uuid, party.party_id);

    return reply.status(201).send({
      party: await buildPartyView(party),
    });
  });

  app.post(
    "/party/invites/:partyId/accept",
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userUuid = request.authUser!.fpixel_uuid;
      const { partyId } = request.params as { partyId: string };
      const party = await getParty(partyId);
      if (!party || !party.invited_uuids.includes(userUuid)) {
        await removeUserInvite(userUuid, partyId);
        return reply.status(404).send({
          error: "NOT_FOUND",
          message: "Party invite not found or expired.",
        });
      }
      if (party.member_uuids.length >= MAX_PARTY_SIZE) {
        return reply.status(409).send({
          error: "PARTY_FULL",
          message: `Party is full (max ${MAX_PARTY_SIZE} players).`,
        });
      }

      // Leave previous party if switching
      const current = await getUserParty(userUuid);
      if (current && current.party_id !== party.party_id) {
        await removeMemberFromCurrentParty(userUuid);
      }

      party.invited_uuids = party.invited_uuids.filter((u) => u !== userUuid);
      if (!party.member_uuids.includes(userUuid)) {
        party.member_uuids.push(userUuid);
      }
      await saveParty(party);
      await storeSet(`${USER_PARTY_KEY_PREFIX}${userUuid}`, party.party_id);
      await removeUserInvite(userUuid, party.party_id);

      return reply.status(200).send({
        party: await buildPartyView(party),
      });
    },
  );

  app.post(
    "/party/invites/:partyId/decline",
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userUuid = request.authUser!.fpixel_uuid;
      const { partyId } = request.params as { partyId: string };
      const body = (request.body ?? {}) as { target_uuid?: string };
      const party = await getParty(partyId);

      if (party) {
        if (body.target_uuid && party.leader_uuid === userUuid) {
          const targetUuid = body.target_uuid.trim();
          party.invited_uuids = party.invited_uuids.filter((u) => u !== targetUuid);
          await saveParty(party);
          await removeUserInvite(targetUuid, partyId);
        } else {
          party.invited_uuids = party.invited_uuids.filter((u) => u !== userUuid);
          await saveParty(party);
          await removeUserInvite(userUuid, partyId);
        }
      } else {
        await removeUserInvite(userUuid, partyId);
      }

      const currentParty = await getUserParty(userUuid);
      return reply.status(200).send({
        party: await buildPartyView(currentParty),
        incoming_invites: await buildIncomingInvites(userUuid),
      });
    },
  );

  app.post("/party/leave", { preHandler: [authenticate] }, async (request, reply) => {
    const userUuid = request.authUser!.fpixel_uuid;
    await removeMemberFromCurrentParty(userUuid);
    return reply.status(200).send({ party: null });
  });

  app.post("/party/kick", { preHandler: [authenticate] }, async (request, reply) => {
    const callerUuid = request.authUser!.fpixel_uuid;
    const body = (request.body ?? {}) as { target_uuid?: string };
    const targetUuid = body.target_uuid?.trim();
    if (!targetUuid) {
      return reply.status(400).send({
        error: "VALIDATION_ERROR",
        message: "target_uuid is required.",
      });
    }
    const party = await getUserParty(callerUuid);
    if (!party) {
      return reply.status(404).send({
        error: "NOT_FOUND",
        message: "You are not in a party.",
      });
    }
    if (party.leader_uuid !== callerUuid) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "Only the party leader can kick members.",
      });
    }
    if (targetUuid === callerUuid) {
      return reply.status(400).send({
        error: "VALIDATION_ERROR",
        message: "Use leave to exit your own party.",
      });
    }
    if (!party.member_uuids.includes(targetUuid)) {
      return reply.status(404).send({
        error: "NOT_FOUND",
        message: "Player is not in your party.",
      });
    }

    party.member_uuids = party.member_uuids.filter((u) => u !== targetUuid);
    await storeDel(`${USER_PARTY_KEY_PREFIX}${targetUuid}`);
    await saveParty(party);

    return reply.status(200).send({
      party: await buildPartyView(party),
    });
  });
}
