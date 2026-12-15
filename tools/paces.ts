// Prints the pace rider's time for every built-in trail (paste into src/game/paces.ts).
//   npx tsx tools/paces.ts
import { neutralInput } from '../src/sim/bike';
import { bikeById } from '../src/sim/bikes';
import { Autopilot } from '../src/sim/bot';
import { LEVELS } from '../src/sim/levels';
import { Session } from '../src/sim/session';
import { buildWorldSync } from '../src/sim/world';

const H = 1 / 120;
for (const level of LEVELS) {
  const world = buildWorldSync(level);
  const session = new Session(world, bikeById('ridgeline'));
  const bot = new Autopilot(world.trail);
  const input = neutralInput();
  session.begin('timetrial', 0);
  let crashes = 0;
  for (let step = 0; step < 120 * 420 && session.state !== 'finished'; step++) {
    bot.update(session.bike, session.s, input);
    session.update(H, input);
    for (const e of session.events) if (e.type === 'crash') crashes++;
    session.events.length = 0;
    if (session.state === 'crashed' && session.crashTimer > 1.5) session.respawn();
    else if (session.stuckTime > 2) session.respawn();
  }
  console.log(`  ${level.id}: ${session.finishTime.toFixed(1)},${crashes ? ` // ${crashes} crashes!` : ''}${session.state !== 'finished' ? ' // DID NOT FINISH' : ''}`);
}
