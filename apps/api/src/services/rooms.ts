import crypto from 'node:crypto';
import mongoose from 'mongoose';
import type {
  RoomChampion,
  RoomDetailResponse,
  RoomLeaderboardEntry,
  RoomLeaderboardResponse,
  RoomMemberView,
  RoomSummary,
} from '@krikbuzz/shared';
import { MatchModel } from '../models/Match.js';
import { RivalryRoomModel, type RivalryRoomFields } from '../models/RivalryRoom.js';
import {
  RivalryRoomMemberModel,
  type RivalryRoomMemberFields,
} from '../models/RivalryRoomMember.js';
import { UserModel, isDuplicateKeyError } from '../models/User.js';
import { UserMatchStatsModel, type UserMatchStatsFields } from '../models/UserMatchStats.js';
import { matchHub } from '../ws/matchHub.js';
import { awardXpIdempotent, unlockAchievementIdempotent } from './progression.js';

const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INVITE_LENGTH = 8;

export class RoomHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'RoomHttpError';
    this.status = status;
  }
}

export function generateInviteCode(): string {
  const bytes = crypto.randomBytes(INVITE_LENGTH);
  let code = '';
  for (let i = 0; i < INVITE_LENGTH; i++) {
    code += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return code;
}

async function buildRoomLeaderboardAndMembers(params: {
  room: RivalryRoomFields & { _id: mongoose.Types.ObjectId };
  currentUserId: string;
}): Promise<{
  members: RoomMemberView[];
  leaderboard: RoomLeaderboardEntry[];
  champion: RoomChampion | null;
}> {
  const memberDocs = await RivalryRoomMemberModel.find({
    roomId: params.room._id,
  })
    .sort({ joinedAt: 1 })
    .lean<RivalryRoomMemberFields[]>();

  const userIds = memberDocs.map((m) => m.userId);
  const [users, stats] = await Promise.all([
    UserModel.find({ _id: { $in: userIds } })
      .select('name avatarUrl')
      .lean<Array<{ _id: unknown; name: string; avatarUrl?: string }>>(),
    UserMatchStatsModel.find({
      matchId: params.room.matchId,
      userId: { $in: userIds },
    }).lean<UserMatchStatsFields[]>(),
  ]);

  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const statsMap = new Map(stats.map((s) => [String(s.userId), s]));

  const members: RoomMemberView[] = memberDocs.map((m) => {
    const uid = String(m.userId);
    const u = userMap.get(uid);
    return {
      userId: uid,
      displayName: u?.name ?? 'Fan',
      ...(u?.avatarUrl ? { avatarUrl: u.avatarUrl } : {}),
      role: m.role,
      joinedAt: new Date(m.joinedAt).toISOString(),
    };
  });

  const unsorted = memberDocs.map((m) => {
    const uid = String(m.userId);
    const u = userMap.get(uid);
    const st = statsMap.get(uid);
    return {
      userId: uid,
      displayName: u?.name ?? 'Fan',
      ...(u?.avatarUrl ? { avatarUrl: u.avatarUrl } : {}),
      totalPoints: st?.totalPoints ?? 0,
      correctPredictions: st?.correctPredictions ?? 0,
      totalPredictions: st?.totalPredictions ?? 0,
      isCurrentUser: uid === params.currentUserId,
    };
  });

  unsorted.sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (b.correctPredictions !== a.correctPredictions) {
      return b.correctPredictions - a.correctPredictions;
    }
    if (b.totalPredictions !== a.totalPredictions) {
      return b.totalPredictions - a.totalPredictions;
    }
    return a.userId.localeCompare(b.userId);
  });

  const leaderboard: RoomLeaderboardEntry[] = unsorted.map((row, idx) => ({
    rank: idx + 1,
    ...row,
  }));

  const top = leaderboard[0];
  const champion: RoomChampion | null =
    top && top.totalPoints > 0
      ? {
          userId: top.userId,
          displayName: top.displayName,
          totalPoints: top.totalPoints,
        }
      : null;

  return { members, leaderboard, champion };
}

function serializeRoomSummary(params: {
  room: RivalryRoomFields & { _id: mongoose.Types.ObjectId };
  currentUserId: string;
  joinedAt: Date;
  champion: RoomChampion | null;
}): RoomSummary {
  return {
    id: String(params.room._id),
    name: params.room.name,
    matchId: params.room.matchId,
    inviteCode: params.room.inviteCode,
    ownerId: String(params.room.ownerId),
    memberCount: params.room.memberCount,
    champion: params.champion,
    isOwner: String(params.room.ownerId) === params.currentUserId,
    joinedAt: new Date(params.joinedAt).toISOString(),
    createdAt: new Date(params.room.createdAt).toISOString(),
  };
}

async function assertRoomMembership(
  roomId: string,
  userId: string,
): Promise<{
  room: RivalryRoomFields & { _id: mongoose.Types.ObjectId };
  membership: RivalryRoomMemberFields;
}> {
  if (!mongoose.Types.ObjectId.isValid(roomId)) {
    throw new RoomHttpError(404, 'Room not found');
  }

  const roomObjectId = new mongoose.Types.ObjectId(roomId);
  const room = await RivalryRoomModel.findById(roomObjectId).lean<
    (RivalryRoomFields & { _id: mongoose.Types.ObjectId }) | null
  >();
  if (!room) {
    throw new RoomHttpError(404, 'Room not found');
  }

  const membership = await RivalryRoomMemberModel.findOne({
    roomId: roomObjectId,
    userId: new mongoose.Types.ObjectId(userId),
  }).lean<RivalryRoomMemberFields | null>();

  if (!membership) {
    throw new RoomHttpError(403, 'You must be a member of this room to access it.');
  }

  return { room, membership };
}

export async function createRivalryRoom(params: {
  ownerId: string;
  name: string;
  matchId: string;
}): Promise<RoomDetailResponse> {
  const matchExists = await MatchModel.exists({ matchId: params.matchId });
  if (!matchExists) {
    throw new RoomHttpError(404, 'Match not found');
  }

  const ownerObjectId = new mongoose.Types.ObjectId(params.ownerId);
  let roomDoc: (RivalryRoomFields & { _id: mongoose.Types.ObjectId }) | null = null;

  for (let attempt = 0; attempt < 5; attempt++) {
    const inviteCode = generateInviteCode();
    try {
      const created = await RivalryRoomModel.create({
        name: params.name,
        matchId: params.matchId,
        inviteCode,
        ownerId: ownerObjectId,
        memberCount: 1,
      });
      roomDoc = created.toObject() as RivalryRoomFields & { _id: mongoose.Types.ObjectId };
      break;
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }
  }

  if (!roomDoc) {
    throw new Error('Unable to generate a unique room invite code.');
  }

  const joinedAt = new Date();
  await RivalryRoomMemberModel.create({
    roomId: roomDoc._id,
    userId: ownerObjectId,
    role: 'owner',
    joinedAt,
  });

  const { members, leaderboard, champion } = await buildRoomLeaderboardAndMembers({
    room: roomDoc,
    currentUserId: params.ownerId,
  });

  return {
    room: serializeRoomSummary({
      room: roomDoc,
      currentUserId: params.ownerId,
      joinedAt,
      champion,
    }),
    members,
    leaderboard,
  };
}

export async function listUserRivalryRooms(userId: string): Promise<RoomSummary[]> {
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const memberships = await RivalryRoomMemberModel.find({ userId: userObjectId })
    .sort({ joinedAt: -1 })
    .lean<RivalryRoomMemberFields[]>();

  if (memberships.length === 0) return [];

  const roomIds = memberships.map((m) => m.roomId);
  const rooms = await RivalryRoomModel.find({ _id: { $in: roomIds } }).lean<
    (RivalryRoomFields & { _id: mongoose.Types.ObjectId })[]
  >();
  const roomMap = new Map(rooms.map((r) => [String(r._id), r]));

  const summaries: RoomSummary[] = [];
  for (const membership of memberships) {
    const room = roomMap.get(String(membership.roomId));
    if (!room) continue;
    const { champion } = await buildRoomLeaderboardAndMembers({
      room,
      currentUserId: userId,
    });
    summaries.push(
      serializeRoomSummary({
        room,
        currentUserId: userId,
        joinedAt: membership.joinedAt,
        champion,
      }),
    );
  }

  return summaries;
}

export async function joinRivalryRoomByCode(params: {
  userId: string;
  inviteCode: string;
}): Promise<RoomDetailResponse> {
  const normalizedCode = params.inviteCode.trim().toUpperCase();
  const room = await RivalryRoomModel.findOne({ inviteCode: normalizedCode }).lean<
    (RivalryRoomFields & { _id: mongoose.Types.ObjectId }) | null
  >();

  if (!room) {
    throw new RoomHttpError(404, 'No Rivalry Room matches that invite code.');
  }

  const userObjectId = new mongoose.Types.ObjectId(params.userId);
  const existing = await RivalryRoomMemberModel.findOne({
    roomId: room._id,
    userId: userObjectId,
  }).lean<RivalryRoomMemberFields | null>();

  let joinedAt = existing?.joinedAt ?? new Date();
  let updatedRoom = room;
  let joinedNow = false;

  if (!existing) {
    try {
      await RivalryRoomMemberModel.create({
        roomId: room._id,
        userId: userObjectId,
        role: 'member',
        joinedAt,
      });
      joinedNow = true;
      const incremented = await RivalryRoomModel.findOneAndUpdate(
        { _id: room._id },
        { $inc: { memberCount: 1 } },
        { returnDocument: 'after' },
      ).lean<(RivalryRoomFields & { _id: mongoose.Types.ObjectId }) | null>();
      if (incremented) updatedRoom = incremented;
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const raceMember = await RivalryRoomMemberModel.findOne({
        roomId: room._id,
        userId: userObjectId,
      }).lean<RivalryRoomMemberFields | null>();
      if (raceMember) joinedAt = raceMember.joinedAt;
    }
  }

  const { members, leaderboard, champion } = await buildRoomLeaderboardAndMembers({
    room: updatedRoom,
    currentUserId: params.userId,
  });

  if (joinedNow) {
    const newMember = members.find((m) => m.userId === params.userId);
    if (newMember) {
      matchHub.publishRoomEvent(
        members.map((m) => m.userId),
        {
          type: 'room:member-joined',
          roomId: String(updatedRoom._id),
          member: newMember,
          memberCount: updatedRoom.memberCount,
        },
      );
    }
  }

  return {
    room: serializeRoomSummary({
      room: updatedRoom,
      currentUserId: params.userId,
      joinedAt,
      champion,
    }),
    members,
    leaderboard,
  };
}

export async function getRivalryRoomDetail(
  roomId: string,
  userId: string,
): Promise<RoomDetailResponse> {
  const { room, membership } = await assertRoomMembership(roomId, userId);
  const { members, leaderboard, champion } = await buildRoomLeaderboardAndMembers({
    room,
    currentUserId: userId,
  });

  return {
    room: serializeRoomSummary({
      room,
      currentUserId: userId,
      joinedAt: membership.joinedAt,
      champion,
    }),
    members,
    leaderboard,
  };
}

export async function getRivalryRoomLeaderboard(
  roomId: string,
  userId: string,
): Promise<RoomLeaderboardResponse> {
  const { room } = await assertRoomMembership(roomId, userId);
  const { leaderboard, champion } = await buildRoomLeaderboardAndMembers({
    room,
    currentUserId: userId,
  });

  return {
    roomId: String(room._id),
    matchId: room.matchId,
    champion,
    entries: leaderboard,
  };
}

export async function leaveRivalryRoom(
  roomId: string,
  userId: string,
): Promise<{ left: true; deletedRoom: boolean }> {
  const { room, membership } = await assertRoomMembership(roomId, userId);
  const roomObjectId = new mongoose.Types.ObjectId(String(room._id));
  const userObjectId = new mongoose.Types.ObjectId(userId);

  const deleted = await RivalryRoomMemberModel.deleteOne({
    roomId: roomObjectId,
    userId: userObjectId,
  });

  if (deleted.deletedCount > 0) {
    await RivalryRoomModel.updateOne(
      { _id: roomObjectId, memberCount: { $gt: 0 } },
      { $inc: { memberCount: -1 } },
    );
  }

  const nextMember = await RivalryRoomMemberModel.findOne({ roomId: roomObjectId })
    .sort({ joinedAt: 1 })
    .lean<RivalryRoomMemberFields | null>();

  if (!nextMember) {
    await RivalryRoomModel.deleteOne({ _id: roomObjectId });
    return { left: true, deletedRoom: true };
  }

  if (membership.role === 'owner') {
    await Promise.all([
      RivalryRoomMemberModel.updateOne(
        { roomId: roomObjectId, userId: nextMember.userId },
        { $set: { role: 'owner' } },
      ),
      RivalryRoomModel.updateOne(
        { _id: roomObjectId },
        { $set: { ownerId: nextMember.userId } },
      ),
    ]);
  }

  return { left: true, deletedRoom: false };
}

export async function processRivalryRoomsAfterSettlement(params: {
  matchId: string;
  simulationCycle: number;
  settledUserIds: readonly string[];
}): Promise<void> {
  if (params.settledUserIds.length === 0) return;

  const userObjectIds = params.settledUserIds.map((id) => new mongoose.Types.ObjectId(id));
  const memberships = await RivalryRoomMemberModel.find({
    userId: { $in: userObjectIds },
  }).lean<RivalryRoomMemberFields[]>();

  if (memberships.length === 0) return;

  const roomIds = Array.from(new Set(memberships.map((m) => String(m.roomId)))).map(
    (id) => new mongoose.Types.ObjectId(id),
  );
  const rooms = await RivalryRoomModel.find({
    _id: { $in: roomIds },
    matchId: params.matchId,
  }).lean<(RivalryRoomFields & { _id: mongoose.Types.ObjectId })[]>();

  for (const room of rooms) {
    const roomIdStr = String(room._id);
    const roomSettledUsers = memberships
      .filter((m) => String(m.roomId) === roomIdStr)
      .map((m) => String(m.userId));

    for (const uid of roomSettledUsers) {
      await awardXpIdempotent({
        userId: uid,
        reason: 'rivalry_challenge',
        referenceId: `rivalry_challenge:${roomIdStr}:${params.matchId}:${params.simulationCycle}`,
      });
    }

    const { members, leaderboard, champion } = await buildRoomLeaderboardAndMembers({
      room,
      currentUserId: '',
    });

    if (champion && champion.totalPoints >= 10) {
      await unlockAchievementIdempotent(champion.userId, 'RIVALRY_WINNER', true);
    }

    matchHub.publishRoomEvent(
      members.map((m) => m.userId),
      {
        type: 'room:leaderboard-updated',
        roomId: roomIdStr,
        matchId: params.matchId,
        champion,
        entries: leaderboard.map((entry) => ({ ...entry, isCurrentUser: false })),
      },
    );
  }
}
