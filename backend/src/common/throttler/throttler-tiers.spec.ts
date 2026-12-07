import 'reflect-metadata';
import { AttemptsController } from '../../attempts/attempts.controller';
import { AuthController } from '../../auth/auth.controller';
import { ClassroomsController } from '../../classrooms/classrooms.controller';
import { HealthController } from '../../health/health.controller';
import { getAuthLoginTracker, getUserTracker } from './user-tracker';

const limit = (target: object, name = 'default') =>
  Reflect.getMetadata(`THROTTLER:LIMIT${name}`, target);
const ttl = (target: object, name = 'default') =>
  Reflect.getMetadata(`THROTTLER:TTL${name}`, target);
const tracker = (target: object, name = 'default') =>
  Reflect.getMetadata(`THROTTLER:TRACKER${name}`, target);
const skipped = (target: object) =>
  Reflect.getMetadata('THROTTLER:SKIPdefault', target);

describe('Gatekeeper throttling tiers (TV1-05)', () => {
  it('limits authentication to 5 requests per minute per IP', () => {
    expect(limit(AuthController)).toBe(5);
    expect(ttl(AuthController)).toBe(60_000);
    expect(tracker(AuthController.prototype.login)).toBe(getAuthLoginTracker);
  });

  it('limits classroom endpoints to 10 requests per minute per IP', () => {
    expect(limit(ClassroomsController)).toBe(10);
    expect(ttl(ClassroomsController)).toBe(60_000);
  });

  it('limits answer saving to 60 requests per minute tracked by user', () => {
    const handler = AttemptsController.prototype.saveAnswer;
    expect(limit(handler)).toBe(60);
    expect(ttl(handler)).toBe(60_000);
    expect(tracker(handler)).toBe(getUserTracker);
  });

  it('keeps health probes exempt from throttling', () => {
    expect(skipped(HealthController)).toBe(true);
  });
});
