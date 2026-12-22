import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabasePool } from "../../db/mariadb.js";
import type { PlayerPresence, PresenceStore } from "../presence/presence.service.js";

export type FriendshipStatus = "pending" | "accepted" | "declined";

interface FriendshipRow {
  id: string;
  requester_fpixel_uuid: string;
  addressee_fpixel_uuid: string;
  status: FriendshipStatus;
  created_at: Date | string;
  updated_at: Date | string;
}

interface AccountLookupRow {
  fpixel_uuid: string;
  username: string;
  email: string;
  rank_id: string | null;
  rank_weight: number | string | null;
}

export interface FriendEntry {
  id: string;
  fpixel_uuid: string;
  username: string | null;
  rank_id: string | null;
  rank_weight: number | null;
  migrated: boolean;
  status: FriendshipStatus;
  presence?: PlayerPresence;
  created_at: string;
  updated_at: string;
}

function toIso(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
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

function buildEntry(
  row: FriendshipRow,
  targetUuid: string,
  lookup: Map<string, AccountLookupRow>,
): FriendEntry {
  const user = lookup.get(targetUuid);
  const migrated = Boolean(
    user && user.email && !user.email.toLowerCase().endsWith("@fpixel.local"),
  );
  return {
    id: row.id,
    fpixel_uuid: targetUuid,
    username: user?.username ?? null,
    rank_id: user?.rank_id ?? null,
    rank_weight:
      user?.rank_weight !== null && user?.rank_weight !== undefined
        ? Number(user.rank_weight)
        : null,
    migrated,
    status: row.status,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

async function findFriendshipById(
  db: DatabasePool,
  requestId: string,
): Promise<FriendshipRow | null> {
  const result = await db.query<FriendshipRow>(
    `SELECT id, requester_fpixel_uuid, addressee_fpixel_uuid, status, created_at, updated_at
       FROM friendships
      WHERE id = ?
      LIMIT 1`,
    [requestId],
  );
  return extractRows<FriendshipRow>(result)[0] ?? null;
}

export function registerFriendsRoutes(
  app: FastifyInstance,
  db: DatabasePool,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  presenceStore?: PresenceStore,
): void {
  app.get("/friends", { preHandler: authenticate }, async (request, reply) => {
    const me = request.authUser!.fpixel_uuid;
    const result = await db.query<FriendshipRow>(
      `SELECT id, requester_fpixel_uuid, addressee_fpixel_uuid, status, created_at, updated_at
         FROM friendships
        WHERE (requester_fpixel_uuid = ? OR addressee_fpixel_uuid = ?)
          AND status IN ('pending', 'accepted')
        ORDER BY updated_at DESC`,
      [me, me],
    );
    const rows = extractRows<FriendshipRow>(result);

    const otherUuids = rows.map((r) =>
      r.requester_fpixel_uuid === me ? r.addressee_fpixel_uuid : r.requester_fpixel_uuid,
    );
    const lookup = await lookupUsers(db, otherUuids);
    const presenceMap = presenceStore
      ? await presenceStore.getPresenceMany(otherUuids)
      : undefined;

    const friends: FriendEntry[] = [];
    const incoming: FriendEntry[] = [];
    const outgoing: FriendEntry[] = [];

    for (const row of rows) {
      const otherUuid =
        row.requester_fpixel_uuid === me ? row.addressee_fpixel_uuid : row.requester_fpixel_uuid;
      const entry = buildEntry(row, otherUuid, lookup);
      if (row.status === "accepted") {
        if (presenceMap) {
          entry.presence = presenceMap.get(otherUuid);
        }
        friends.push(entry);
      } else if (row.addressee_fpixel_uuid === me) {
        incoming.push(entry);
      } else {
        outgoing.push(entry);
      }
    }

    return reply.status(200).send({ friends, incoming, outgoing });
  });

  app.post("/friends/request", { preHandler: authenticate }, async (request, reply) => {
    const me = request.authUser!.fpixel_uuid;
    const body = (request.body ?? {}) as {
      identifier?: unknown;
      username?: unknown;
      fpixel_uuid?: unknown;
    };

    const rawIdentifier =
      typeof body.identifier === "string"
        ? body.identifier
        : typeof body.fpixel_uuid === "string"
          ? body.fpixel_uuid
          : typeof body.username === "string"
            ? body.username
            : "";
    const identifier = rawIdentifier.trim();

    if (!identifier) {
      return reply.status(400).send({
        error: "INVALID_IDENTIFIER",
        message: "Enter a username or FPixel UUID",
      });
    }

    const targetResult = await db.query<{ fpixel_uuid: string; username: string }>(
      `SELECT fpixel_uuid, username
         FROM fpixel_accounts
        WHERE fpixel_uuid = ? OR LOWER(username) = LOWER(?)
        LIMIT 1`,
      [identifier, identifier],
    );
    const target = extractRows<{ fpixel_uuid: string; username: string }>(targetResult)[0];
    if (!target) {
      return reply.status(404).send({
        error: "USER_NOT_FOUND",
        message: `Player "${identifier}" not found`,
      });
    }

    if (target.fpixel_uuid === me) {
      return reply.status(400).send({
        error: "CANNOT_FRIEND_SELF",
        message: "You cannot send a friend request to yourself",
      });
    }

    const existingResult = await db.query<FriendshipRow>(
      `SELECT id, requester_fpixel_uuid, addressee_fpixel_uuid, status, created_at, updated_at
         FROM friendships
        WHERE (requester_fpixel_uuid = ? AND addressee_fpixel_uuid = ?)
           OR (requester_fpixel_uuid = ? AND addressee_fpixel_uuid = ?)
        LIMIT 1`,
      [me, target.fpixel_uuid, target.fpixel_uuid, me],
    );
    const existing = extractRows<FriendshipRow>(existingResult)[0];

    const lookup = await lookupUsers(db, [target.fpixel_uuid]);

    if (existing) {
      if (existing.status === "accepted") {
        return reply.status(409).send({
          error: "ALREADY_FRIENDS",
          message: `You are already friends with ${target.username}`,
        });
      }
      if (existing.status === "pending" && existing.requester_fpixel_uuid === me) {
        return reply.status(409).send({
          error: "REQUEST_ALREADY_SENT",
          message: `Friend request already sent to ${target.username}`,
        });
      }
      if (existing.status === "pending" && existing.addressee_fpixel_uuid === me) {
        // Mutual request: auto-accept the incoming pending request
        await db.execute(
          `UPDATE friendships
              SET status = 'accepted', updated_at = CURRENT_TIMESTAMP(3)
            WHERE id = ?`,
          [existing.id],
        );
        const updated = (await findFriendshipById(db, existing.id)) ?? {
          ...existing,
          status: "accepted" as const,
          updated_at: new Date(),
        };
        return reply.status(200).send({
          request: buildEntry(updated, target.fpixel_uuid, lookup),
          accepted: true,
        });
      }

      // Previously declined: re-open as a fresh pending request from me
      await db.execute(
        `UPDATE friendships
            SET requester_fpixel_uuid = ?, addressee_fpixel_uuid = ?, status = 'pending', updated_at = CURRENT_TIMESTAMP(3)
          WHERE id = ?`,
        [me, target.fpixel_uuid, existing.id],
      );
      const reopened = (await findFriendshipById(db, existing.id)) ?? {
        ...existing,
        requester_fpixel_uuid: me,
        addressee_fpixel_uuid: target.fpixel_uuid,
        status: "pending" as const,
        updated_at: new Date(),
      };
      return reply.status(201).send({
        request: buildEntry(reopened, target.fpixel_uuid, lookup),
        accepted: false,
      });
    }

    const id = crypto.randomUUID();
    const now = new Date();
    await db.execute(
      `INSERT INTO friendships (id, requester_fpixel_uuid, addressee_fpixel_uuid, status, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
      [id, me, target.fpixel_uuid, now, now],
    );

    const created: FriendshipRow = (await findFriendshipById(db, id)) ?? {
      id,
      requester_fpixel_uuid: me,
      addressee_fpixel_uuid: target.fpixel_uuid,
      status: "pending",
      created_at: now,
      updated_at: now,
    };

    return reply.status(201).send({
      request: buildEntry(created, target.fpixel_uuid, lookup),
      accepted: false,
    });
  });

  app.post("/friends/:requestId/accept", { preHandler: authenticate }, async (request, reply) => {
    const me = request.authUser!.fpixel_uuid;
    const { requestId } = request.params as { requestId: string };

    const existing = await findFriendshipById(db, requestId);
    if (!existing) {
      return reply.status(404).send({
        error: "REQUEST_NOT_FOUND",
        message: "Friend request not found",
      });
    }
    if (existing.addressee_fpixel_uuid !== me) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "Only the recipient can accept a friend request",
      });
    }
    if (existing.status !== "pending") {
      return reply.status(409).send({
        error: "REQUEST_NOT_PENDING",
        message: "Friend request is no longer pending",
      });
    }

    await db.execute(
      `UPDATE friendships
          SET status = 'accepted', updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
      [requestId],
    );
    const updated = (await findFriendshipById(db, requestId)) ?? {
      ...existing,
      status: "accepted" as const,
      updated_at: new Date(),
    };
    const lookup = await lookupUsers(db, [existing.requester_fpixel_uuid]);
    return reply.status(200).send({
      friend: buildEntry(updated, existing.requester_fpixel_uuid, lookup),
    });
  });

  app.post("/friends/:requestId/decline", { preHandler: authenticate }, async (request, reply) => {
    const me = request.authUser!.fpixel_uuid;
    const { requestId } = request.params as { requestId: string };

    const existing = await findFriendshipById(db, requestId);
    if (!existing) {
      return reply.status(404).send({
        error: "REQUEST_NOT_FOUND",
        message: "Friend request not found",
      });
    }
    if (existing.addressee_fpixel_uuid !== me && existing.requester_fpixel_uuid !== me) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "You cannot modify this friend request",
      });
    }
    if (existing.status !== "pending") {
      return reply.status(409).send({
        error: "REQUEST_NOT_PENDING",
        message: "Friend request is no longer pending",
      });
    }

    await db.execute(
      `UPDATE friendships
          SET status = 'declined', updated_at = CURRENT_TIMESTAMP(3)
        WHERE id = ?`,
      [requestId],
    );
    return reply.status(200).send({
      id: requestId,
      status: "declined",
    });
  });

  app.delete("/friends/:friendUuid", { preHandler: authenticate }, async (request, reply) => {
    const me = request.authUser!.fpixel_uuid;
    const { friendUuid } = request.params as { friendUuid: string };

    const [result] = await db.execute(
      `DELETE FROM friendships
        WHERE status = 'accepted'
          AND ((requester_fpixel_uuid = ? AND addressee_fpixel_uuid = ?)
            OR (requester_fpixel_uuid = ? AND addressee_fpixel_uuid = ?))`,
      [me, friendUuid, friendUuid, me],
    );
    const affected =
      result && typeof result === "object" && "affectedRows" in result
        ? Number((result as { affectedRows?: number }).affectedRows ?? 0)
        : 0;
    if (affected === 0) {
      return reply.status(404).send({
        error: "FRIENDSHIP_NOT_FOUND",
        message: "Friendship not found",
      });
    }
    return reply.status(200).send({
      removed: true,
      friend_uuid: friendUuid,
    });
  });
}
