const USER_TIME_ZONE =
    process.env.USER_TIME_ZONE || process.env.BOT_TIME_ZONE || process.env.TZ || 'Asia/Baku';

function timeZoneOffsetMinutes(date, timeZone = USER_TIME_ZONE) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date);
    const value = (type) => Number(parts.find((part) => part.type === type)?.value);
    const asUtc = Date.UTC(
        value('year'),
        value('month') - 1,
        value('day'),
        value('hour'),
        value('minute'),
        value('second')
    );
    return Math.round((asUtc - date.getTime()) / 60000);
}

function formatOffset(minutes) {
    const sign = minutes >= 0 ? '+' : '-';
    const abs = Math.abs(minutes);
    const hours = String(Math.floor(abs / 60)).padStart(2, '0');
    const mins = String(abs % 60).padStart(2, '0');
    return `${sign}${hours}:${mins}`;
}

function getCurrentTimeContext(now = new Date(), timeZone = USER_TIME_ZONE) {
    const local = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        weekday: 'long',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).format(now);
    const offset = formatOffset(timeZoneOffsetMinutes(now, timeZone));
    return `Current user timezone: ${timeZone} (UTC${offset}). Current user local time: ${local}. Current UTC time: ${now.toISOString()}. Current Unix time ms: ${now.getTime()}.`;
}

module.exports = {
    USER_TIME_ZONE,
    getCurrentTimeContext
};
