import { MemberRole } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { canAssignRole, ensureNotLastOwner } from './orgs.service';

describe('canAssignRole', () => {
  it('lets an OWNER grant any role', () => {
    expect(canAssignRole(MemberRole.OWNER, MemberRole.OWNER)).toBe(true);
    expect(canAssignRole(MemberRole.OWNER, MemberRole.ADMIN)).toBe(true);
    expect(canAssignRole(MemberRole.OWNER, MemberRole.CONTRIBUTOR)).toBe(true);
  });

  it('stops an ADMIN from granting OWNER', () => {
    expect(canAssignRole(MemberRole.ADMIN, MemberRole.OWNER)).toBe(false);
  });

  it('lets an ADMIN grant ADMIN or CONTRIBUTOR', () => {
    expect(canAssignRole(MemberRole.ADMIN, MemberRole.ADMIN)).toBe(true);
    expect(canAssignRole(MemberRole.ADMIN, MemberRole.CONTRIBUTOR)).toBe(true);
  });

  it('stops a CONTRIBUTOR from granting any role', () => {
    expect(canAssignRole(MemberRole.CONTRIBUTOR, MemberRole.CONTRIBUTOR)).toBe(false);
    expect(canAssignRole(MemberRole.CONTRIBUTOR, MemberRole.ADMIN)).toBe(false);
    expect(canAssignRole(MemberRole.CONTRIBUTOR, MemberRole.OWNER)).toBe(false);
  });
});

describe('ensureNotLastOwner', () => {
  it('throws when the last owner would be removed or demoted', () => {
    expect(() => ensureNotLastOwner(1)).toThrow('An organization needs at least one owner');
    expect(() => ensureNotLastOwner(1)).toThrow(Error);
    expect(() => ensureNotLastOwner(0)).toThrow();
  });

  it('allows the change when another owner remains', () => {
    expect(() => ensureNotLastOwner(2)).not.toThrow();
    expect(() => ensureNotLastOwner(3)).not.toThrow();
  });
});
