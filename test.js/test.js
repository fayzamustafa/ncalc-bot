/* Node host tests: runs the shared fixtures against engine.js. */
'use strict';
var N = require('./engine.js');
var runFixtures = require('./fixtures.js');
var fails = 0, passes = 0;

function chk(name, cond, detail) {
  if (cond) passes++;
  else { fails++; console.log('FAIL: ' + name + (detail ? ' — ' + detail : '')); }
}
function onFail() { fails++; }

runFixtures(N, chk, onFail);

console.log('\n' + N.CALCS.length + ' calculators, ' + passes + ' passed, ' + fails + ' failed');
if (fails) process.exit(1);
