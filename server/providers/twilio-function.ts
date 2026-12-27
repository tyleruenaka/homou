import { NOTICE } from '../../shared/calls.ts'

/** Goes up when the scripts below change. A phone that was set up with an older one gets these as soon as it needs them. */
export const SCRIPT = 7
/**
 * Numbers in the US and Canada, never 1-900. Many islands begin with +1 as well and cost up to 50 cents a minute instead of one or two, and American Samoa (684) does too.
 * Twilio's list of voice prices has every area code.
 */
export const US_AND_CANADA = /^\+1(?!900|242|246|264|268|284|345|441|473|649|658|664|684|721|758|767|784|809|829|849|868|869|876)[2-9]\d{2}[2-9]\d{6}$/
/** The variable with the settings a number has of its own. */
export const ownSettings = (number: string) => `LINE_${number.replace(/\D/g, '')}`
export const hoursSettings = (short: string) => `HOURS_${short}`
/**
 * The small script stored inside the owner's Twilio account, one for all numbers. It answers when a call comes in, even with this
 * computer off. Twilio only accepts requests it signed itself ("protected"). It holds no secrets: its settings are variables.
 * Whatever goes wrong in it ends in a message after the beep. When it does not even start, Twilio asks MESSAGE_FUNCTION instead.
 */
export const VOICE_FUNCTION = `const MUSIC = 'https://s3.amazonaws.com/com.twilio.sounds.music/MARKOVICHAMP-Borghestral.mp3';
const mayCall = function (number) { return ${US_AND_CANADA}.test(number); };

const takeMessage = function (twiml, context, own) {
  if (own.play) twiml.play(own.play);
  else if (own.greeting) twiml.say(own.greeting);
  else if (context.GREETING_URL) twiml.play(context.GREETING_URL);
  else twiml.say(context.GREETING || 'Sorry we missed you. Please leave a message after the beep.');
  // The action is always set, because without it Twilio runs this address again and loops.
  twiml.record({ action: '/voice?step=done', maxLength: 119, timeout: 5, playBeep: true, transcribe: true });
};

const run = function (context, event, twiml) {
  const from = String(event.From || '');
  // Which number of ours it is on, the one that was called or the one that calls, and what is set for it alone.
  const line = String(event.line || (from.startsWith('client:') ? event.CallFrom || context.CRM_NUMBER : event.To) || '');
  let own = {};
  try { own = JSON.parse(context['LINE_' + line.replace(/\\D/g, '')] || '{}'); } catch (err) { /* The settings for all numbers do. */ }
  const recorded = own.record === undefined ? context.RECORD_CALLS === 'true' : own.record;
  const record = recorded ? 'record-from-answer-dual' : 'do-not-record';
  // Said to the other side before anybody talks.
  const notice = recorded ? (own.notice === undefined && own.record ? '${NOTICE}' : own.notice) : '';
  // Who rings, as the CRM wrote it into the address: "0_k1m2n3-s4a5m6" is the first person together with one teammate, and after them another one.
  // "p14155550123" is somebody's own phone, which has to press 1, and "n14155550123" a number that somebody asks something first.
  // "p14155550123hk1m2n3" is a phone that only rings in the hours of that teammate.
  const known = function (x) { return /^(0|[a-z0-9]{6})$/.test(x) || (/^[pn]\\d+(h(0|[a-z0-9]{6}))?$/.test(x) && mayCall('+' + /\\d+/.exec(x)[0])); };
  const named = String(event.ring || '').split('-').map(function (g) { return g.split('_').filter(known).slice(0, 10); }).filter(function (g) { return g.length; }).slice(0, 5);
  // A call that is handed over: "ask" is the talk before it, "give" rings whoever gets it and then whoever had it, "back" only whoever had it.
  const kind = /^(ask|give|back)$/.test(event.kind) ? event.kind : '';
  // They are kept as "America/New_York 09:00-17:00MonTueWed", and looked at once, when somebody calls. What goes on from there names the phones without them.
  const timed = /^(p\\d{7,})h(.+)$/;
  const inHours = function (x) {
    const parts = timed.exec(x), hours = parts && context['HOURS_' + parts[2]];
    if (!hours) return true;
    const now = new Date().toLocaleString('en-US', { timeZone: hours.split(' ')[0], weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }), time = now.slice(-5);
    return hours.split(' ').slice(1).some(function (h) { return h.indexOf(now.slice(0, 3)) > 0 && time >= h.slice(0, 5) && time < h.slice(6, 11); });
  };
  const groups = named.map(function (g) { return g.filter(inHours).map(function (x) { return x.replace(timed, '$1'); }); }).filter(function (g) { return g.length; });
  const plan = groups.length ? groups : named.length || event.ring === 'none' ? [] : [['0']];
  const next = function (step, more) {
    const to = Object.assign({ step: step, line: line }, event.ring && { ring: groups.length ? groups.map(function (g) { return g.join('_'); }).join('-') : event.ring }, kind && { kind: kind, call: event.call || '', who: event.who || '' }, more);
    return '/voice?' + new URLSearchParams(to).toString();
  };
  const isPhone = function (x) { return /^[pn]\\d{7}/.test(x); };
  // The voicemail of a phone can stop all the others from ringing, and nothing says whose it was. So the phones ring again in two halves, and after that only the browsers.
  const round = function (i, again) {
    const phones = plan[i].filter(isPhone), half = Math.ceil(phones.length / 2);
    const now = !again ? phones : phones.length < 2 || again > 2 ? [] : again === 1 ? phones.slice(0, half) : phones.slice(half);
    return plan[i].filter(function (x) { return !isPhone(x) || now.indexOf(x) >= 0; });
  };
  const ring = function (i, again) {
    const people = round(i, again);
    const options = { timeout: Number(context.RING_SECONDS) || 20, answerOnBridge: true, record: kind === 'ask' ? 'do-not-record' : record, action: next('after', Object.assign({ i: i }, again && { again: again })) };
    // Their own phone shows the number of the CRM. Whoever calls back from its list reaches the CRM, and the customer never sees that phone.
    if (people.some(isPhone)) options.callerId = line;
    const dial = twiml.dial(options);
    const customer = String(event.who || from);
    people.forEach(function (who) {
      if (who.charAt(0) === 'n' && isPhone(who)) return dial.number('+' + who.slice(1));
      if (isPhone(who)) return dial.number({ url: '/voice?' + new URLSearchParams({ step: 'press', who: customer }).toString() }, '+' + who.slice(1));
      const client = dial.client();
      client.identity(context.CRM_IDENTITY + (who === '0' ? '' : '_' + who));
      // Everybody gets the call id, so both sides log the same call.
      client.parameter({ name: 'callSid', value: String(event.call || event.CallSid || '') });
      client.parameter({ name: 'line', value: line });
      client.parameter({ name: 'from', value: customer });
      if (kind) client.parameter({ name: 'kind', value: kind === 'give' && i > 0 ? 'back' : kind });
    });
  };

  if (event.step === 'done') {
    twiml.hangup();
  } else if (event.step === 'notice') {
    // Whoever we call has picked up. They hear this first, while it still rings on our side.
    if (notice) twiml.say(notice);
  } else if (event.step === 'press') {
    // On somebody's own phone, before they hear the caller. Its voicemail presses nothing.
    const digits = /^\\+1(\\d{10})$/.exec(String(event.who || ''));
    twiml.gather({ numDigits: 1, timeout: 6, action: '/voice?step=pressed' }).say('Press 1 to take a call' + (digits ? ' from ' + digits[1].split('').join(' ') : '') + '.');
    twiml.hangup();
  } else if (event.step === 'pressed') {
    // Nothing at all lets the two talk.
    if (String(event.Digits) !== '1') twiml.hangup();
  } else if (event.step === 'hold') {
    // Out of the queue without having been put through to somebody, it goes back to whoever had the call.
    twiml.enqueue({ action: next('after', { i: -1 }), waitUrl: '/voice?step=wait' }, String(event.call));
  } else if (event.step === 'wait') {
    // Nobody waits for ever, also when the CRM was closed in the middle.
    if (Number(event.QueueTime) > 240) twiml.leave(); else twiml.play(MUSIC);
  } else if (event.step === 'join') {
    twiml.dial({ timeout: 10, record: record }).queue(String(event.call));
  } else if (event.step === 'after') {
    const i = Number(event.i) || 0;
    const answered = event.DialCallStatus === 'completed' || event.DialCallStatus === 'answered';
    // A phone that was picked up without pressing 1 counts as completed too, and only DialBridged tells the two apart.
    const talked = event.QueueResult ? /^(bridged|redirected-from-bridged)$/.test(event.QueueResult) : event.DialBridged === undefined ? answered : String(event.DialBridged) === 'true';
    const again = Number(event.again) || 0, cutShort = answered && !talked && plan[i] && round(i, again).some(isPhone);
    if (talked) {
      twiml.hangup();
    } else if (cutShort && round(i, again + 1).length) {
      ring(i, again + 1);
    } else if (plan[i + 1]) {
      ring(i + 1);
    } else if (kind === 'ask') {
      twiml.hangup();
    } else {
      takeMessage(twiml, context, own);
    }
  } else if (from.startsWith('client:')) {
    // The CRM is calling somebody.
    const to = String(event.To || '');
    const me = 'client:' + context.CRM_IDENTITY;
    const mine = from === me || from.startsWith(me + '_');
    // Twilio itself refuses a number that is not on the account.
    const callerId = /^\\+\\d{8,15}$/.test(String(event.CallFrom || '')) ? event.CallFrom : context.CRM_NUMBER;
    if (mine && kind === 'ask' && groups.length) {
      ring(0);
    } else if (mine && mayCall(to)) {
      const dial = twiml.dial({ callerId: callerId, answerOnBridge: true, record: record });
      if (notice) dial.number({ url: next('notice') }, to); else dial.number(to);
    } else {
      twiml.say('That number cannot be called from the CRM.');
    }
  } else if (!plan.length || (own.voicemail && !kind)) {
    takeMessage(twiml, context, own);
  } else {
    // Somebody is calling in, or a call is given to somebody, who heard it before.
    if (notice && !kind) twiml.say(notice);
    ring(0);
  }
};

exports.handler = function (context, event, callback) {
  let twiml = new Twilio.twiml.VoiceResponse();
  try { run(context, event, twiml); } catch (err) {
    console.error(err);
    twiml = new Twilio.twiml.VoiceResponse();
    if (/^(done|press|pressed|join)$/.test(event.step) || event.kind === 'ask') twiml.hangup(); else takeMessage(twiml, { GREETING: context.GREETING }, {});
  }
  callback(null, twiml);
};
`
/** What Twilio asks when the script above does not answer, or a greeting cannot be played. As short as it can be, so that a caller always gets to leave a message. */
export const MESSAGE_FUNCTION = `exports.handler = function (context, event, callback) {
  const twiml = new Twilio.twiml.VoiceResponse();
  if (event.step === 'done') {
    twiml.hangup();
  } else {
    twiml.say(context.GREETING || 'Sorry we missed you. Please leave a message after the beep.');
    twiml.record({ action: '/message?step=done', maxLength: 119, timeout: 5, playBeep: true, transcribe: true });
  }
  callback(null, twiml);
};
`
