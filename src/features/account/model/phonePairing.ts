import { PHONE_PAIRING } from "../../../config/engineApi";
import { createOwnerInvite, type Bindings, type InviteCode } from "../../team/model/teamEngine";

/*
 * Settings › Account › Your phone: a code that pairs a device the owner holds
 * (the phone's owner console) so it can answer decision cards. Ported from the
 * Incord desktop's `incord-dashboard/src/components/RelayDevice.tsx`. The
 * engine forwards the mint to the account's server (`teamEngine.ts`
 * createOwnerInvite); the phone redeems it there (`/v1/owner/enroll` or
 * `/v1/owner/pair` on the gateway), so the machine must be linked to an account.
 * Sibling: a team's own pairing code, `team/ui/TeamDetail.tsx` pairOwnerDevice.
 */

/**
 * Where this machine pairs a phone: the first team it syncs, or else the
 * account's own devices, `own:<member id>` (the server parses that scope; the
 * engine's `is_personal_scope` stores it). The member id is the account this
 * machine is signed in as, from `GET /v1/memory/p2p/bindings`. Pairing used to
 * need a team, so an owner who never made one signed in cleanly and could never
 * pair. Empty when there is neither a team nor an account: nothing to pair into.
 */
export function phonePairScope({ bindings, memberId }: Pick<Bindings, "bindings" | "memberId">): string {
  const team = bindings.find((b) => !b.removed && b.teamId)?.teamId;
  if (team) return team;
  const id = memberId.trim();
  return id ? `own:${id}` : "";
}

/** Mints a phone pairing code under `scope`, with the uses and lifetime the config sets. */
export const createPhonePairingCode = (scope: string): Promise<InviteCode> =>
  createOwnerInvite(scope, PHONE_PAIRING.uses, PHONE_PAIRING.ttlHours);
