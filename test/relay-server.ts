import { RelayFixture } from './relay-fixture';

async function main(): Promise<void> {
  const relay = new RelayFixture();
  await relay.start();
  console.log(`RELAY_URL=${relay.url}`);
  let reported = 0;
  setInterval(() => {
    for (; reported < relay.pushes.length; reported++) console.log(`PUSH=${JSON.stringify(relay.pushes[reported])}`);
  }, 50);
}

void main();
