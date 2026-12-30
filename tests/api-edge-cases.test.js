import {after, before, describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {addDaysISO, getCurrentLocalDateTime} from '../src/date.js';
import {startServer} from './server-helper.js';

describe('GET /api/rooms edge cases', () => {
  let server;
  before(async () => {
    server = await startServer();
  });
  after(async () => {
    await server.stop();
  });

  it('returns seeded rooms ordered by id without bookedSlots when date is omitted', async () => {
    const res = await server.api('/api/rooms');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, [
      {id: 1, name: 'Phòng Sen', capacity: 6},
      {id: 2, name: 'Phòng Trúc', capacity: 10},
      {id: 3, name: 'Phòng Mai', capacity: 20},
    ]);
    for (const room of res.body) {
      assert.equal('bookedSlots' in room, false);
    }
  });

  it('returns empty bookedSlots on an unbooked date, excludes cancelled bookings, and sorts slots ascending by startTime', async () => {
    const emptyRes = await server.api('/api/rooms?date=2032-01-10');
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(
      emptyRes.body.map((r) => ({id: r.id, bookedSlots: r.bookedSlots})),
      [
        {id: 1, bookedSlots: []},
        {id: 2, bookedSlots: []},
        {id: 3, bookedSlots: []},
      ],
    );

    const date = '2032-01-11';
    const slotsToCreate = [
      {startTime: '14:00', endTime: '15:00', title: 'Chiều'},
      {startTime: '09:00', endTime: '10:00', title: 'Sáng sớm'},
      {startTime: '16:00', endTime: '17:00', title: 'Sẽ hủy'},
      {startTime: '11:00', endTime: '12:00', title: 'Gần trưa'},
    ];
    for (const slot of slotsToCreate) {
      const created = await server.api('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({roomId: 1, owner: 'Nam', date, ...slot}),
      });
      assert.equal(created.status, 201);
    }

    const bookings = (await server.api('/api/bookings?owner=Nam')).body;
    const toCancel = bookings.find((b) => b.date === date && b.title === 'Sẽ hủy');
    assert.ok(toCancel);
    const cancelRes = await server.api(`/api/bookings/${toCancel.id}/cancel`, {method: 'POST'});
    assert.equal(cancelRes.status, 200);

    const roomsRes = await server.api(`/api/rooms?date=${date}`);
    assert.equal(roomsRes.status, 200);
    const room1 = roomsRes.body.find((r) => r.id === 1);
    const room2 = roomsRes.body.find((r) => r.id === 2);
    const room3 = roomsRes.body.find((r) => r.id === 3);

    assert.deepEqual(room1.bookedSlots, [
      {startTime: '09:00', endTime: '10:00'},
      {startTime: '11:00', endTime: '12:00'},
      {startTime: '14:00', endTime: '15:00'},
    ]);
    assert.deepEqual(room2.bookedSlots, []);
    assert.deepEqual(room3.bookedSlots, []);
  });
});

describe('GET /api/bookings edge cases', () => {
  let server;
  before(async () => {
    server = await startServer();
  });
  after(async () => {
    await server.stop();
  });

  it('returns bookings across multiple owners ordered by date ASC, startTime ASC, id ASC with roomName and seriesId', async () => {
    // Seeded data has Nam on 2027-03-15 09:00 (room 1, id 1), Ha on 2027-03-15 13:30 (room 2, id 3), Nam on 2027-03-16 14:00 (room 3, id 2).
    // Add Lan at the exact same date & startTime as id 1 to exercise the id ASC tie-breaker, plus a recurring series for seriesId.
    const lanRes = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 2,
        owner: 'Lan',
        title: 'Họp cùng giờ khác phòng',
        date: '2027-03-15',
        startTime: '09:00',
        endTime: '10:00',
      }),
    });
    assert.equal(lanRes.status, 201);

    const seriesRes = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 1,
        owner: 'Nam',
        title: 'Chuỗi trước ngày seed',
        date: '2027-03-10',
        startTime: '08:00',
        endTime: '09:00',
        repeatWeekly: true,
        weeks: 2,
      }),
    });
    assert.equal(seriesRes.status, 201);

    const allRes = await server.api('/api/bookings');
    assert.equal(allRes.status, 200);
    const rows = allRes.body;

    const owners = new Set(rows.map((r) => r.owner));
    assert.ok(owners.has('Nam'));
    assert.ok(owners.has('Hà'));
    assert.ok(owners.has('Lan'));

    for (let i = 1; i < rows.length; i += 1) {
      const prev = rows[i - 1];
      const curr = rows[i];
      const cmp =
        prev.date.localeCompare(curr.date) ||
        prev.startTime.localeCompare(curr.startTime) ||
        prev.id - curr.id;
      assert.ok(cmp <= 0, `Expected ${JSON.stringify(prev)} <= ${JSON.stringify(curr)}`);
    }

    const seededNam = rows.find((r) => r.owner === 'Nam' && r.date === '2027-03-15' && r.startTime === '09:00');
    const createdLan = rows.find((r) => r.owner === 'Lan' && r.date === '2027-03-15' && r.startTime === '09:00');
    assert.ok(seededNam);
    assert.ok(createdLan);
    assert.ok(rows.indexOf(seededNam) < rows.indexOf(createdLan));
    assert.equal(seededNam.roomName, 'Phòng Sen');
    assert.equal(seededNam.seriesId, null);
    assert.equal(createdLan.roomName, 'Phòng Trúc');
    assert.equal(createdLan.seriesId, null);

    const seriesRows = rows.filter((r) => r.seriesId === seriesRes.body.seriesId);
    assert.equal(seriesRows.length, 2);
    assert.equal(seriesRows[0].roomName, 'Phòng Sen');
  });

  it('returns an empty array for a non-existent owner', async () => {
    const res = await server.api('/api/bookings?owner=KhongTonTai');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, []);
  });
});

describe('POST /api/bookings recurring edge cases', () => {
  let server;
  before(async () => {
    server = await startServer();
  });
  after(async () => {
    await server.stop();
  });

  it('rejects invalid weeks values (13, 2.5, string) with 400', async () => {
    for (const weeks of [13, 2.5, '3']) {
      const res = await server.api('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({
          roomId: 1,
          owner: 'Nam',
          title: 'Lặp tuần sai',
          date: '2032-02-01',
          startTime: '09:00',
          endTime: '10:00',
          repeatWeekly: true,
          weeks,
        }),
      });
      assert.equal(res.status, 400);
      assert.deepEqual(res.body, {error: 'Số tuần lặp phải là số nguyên từ 2 đến 12'});
    }
  });

  it('returns 409 when all candidate weeks conflict, even with skipConflicts: true', async () => {
    for (const date of ['2032-03-01', '2032-03-08']) {
      const blocker = await server.api('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({
          roomId: 1,
          owner: 'Hà',
          title: 'Chặn toàn bộ',
          date,
          startTime: '10:00',
          endTime: '11:00',
        }),
      });
      assert.equal(blocker.status, 201);
    }

    for (const skipConflicts of [false, true]) {
      const res = await server.api('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({
          roomId: 1,
          owner: 'Nam',
          title: 'Lặp bị chặn hết',
          date: '2032-03-01',
          startTime: '10:00',
          endTime: '11:00',
          repeatWeekly: true,
          weeks: 2,
          skipConflicts,
        }),
      });
      assert.equal(res.status, 409);
      assert.deepEqual(res.body, {error: 'Tất cả các tuần được chọn đều đã có lịch đặt'});
    }
  });

  it('creates all occurrences with shared seriesId when zero conflicts exist and ignores cancelled bookings', async () => {
    const cancelledBlocker = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 2,
        owner: 'Hà',
        title: 'Đã hủy không chặn lặp',
        date: '2032-04-12',
        startTime: '09:00',
        endTime: '10:00',
      }),
    });
    assert.equal(cancelledBlocker.status, 201);

    const existing = (await server.api('/api/bookings?owner=Hà')).body.find(
      (b) => b.date === '2032-04-12' && b.title === 'Đã hủy không chặn lặp',
    );
    assert.ok(existing);
    assert.equal((await server.api(`/api/bookings/${existing.id}/cancel`, {method: 'POST'})).status, 200);

    const createRes = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 2,
        owner: 'Nam',
        title: 'Họp định kỳ không vướng',
        date: '2032-04-05',
        startTime: '09:00',
        endTime: '10:00',
        repeatWeekly: true,
        weeks: 3,
      }),
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.ok, true);
    assert.equal(createRes.body.createdCount, 3);
    assert.ok(createRes.body.seriesId);
    assert.deepEqual(createRes.body.dates, ['2032-04-05', '2032-04-12', '2032-04-19']);

    const seriesBookings = (await server.api('/api/bookings?owner=Nam')).body.filter(
      (b) => b.seriesId === createRes.body.seriesId,
    );
    assert.equal(seriesBookings.length, 3);
    assert.deepEqual(
      seriesBookings.map((b) => b.date),
      ['2032-04-05', '2032-04-12', '2032-04-19'],
    );
    for (const b of seriesBookings) {
      assert.equal(b.status, 'booked');
      assert.equal(b.seriesId, createRes.body.seriesId);
    }
  });

  it('persists 0 bookings on partialConflict (409)', async () => {
    const blocker = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 3,
        owner: 'Hà',
        title: 'Chặn tuần 2 nguyên tử',
        date: '2032-05-10',
        startTime: '14:00',
        endTime: '15:00',
      }),
    });
    assert.equal(blocker.status, 201);

    const attempt = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 3,
        owner: 'Nam',
        title: 'Lịch nguyên tử không lưu',
        date: '2032-05-03',
        startTime: '14:00',
        endTime: '15:00',
        repeatWeekly: true,
        weeks: 3,
      }),
    });
    assert.equal(attempt.status, 409);
    assert.equal(attempt.body.partialConflict, true);

    const persisted = (await server.api('/api/bookings?owner=Nam')).body.filter(
      (b) => b.title === 'Lịch nguyên tử không lưu',
    );
    assert.equal(persisted.length, 0);

    for (const freeDate of ['2032-05-03', '2032-05-17']) {
      const roomsRes = await server.api(`/api/rooms?date=${freeDate}`);
      const room3 = roomsRes.body.find((r) => r.id === 3);
      assert.deepEqual(room3.bookedSlots, []);
    }
  });
});

describe('POST /api/bookings/:id/cancel edge cases', () => {
  let server;
  before(async () => {
    server = await startServer();
  });
  after(async () => {
    await server.stop();
  });

  it('defaults scope to single when POST cancel has an empty body and returns cancelledIds: [] when re-cancelling', async () => {
    const seriesRes = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 1,
        owner: 'Nam',
        title: 'Chuỗi hủy mặc định single',
        date: '2032-06-01',
        startTime: '09:00',
        endTime: '10:00',
        repeatWeekly: true,
        weeks: 2,
      }),
    });
    assert.equal(seriesRes.status, 201);

    const occs = (await server.api('/api/bookings?owner=Nam')).body.filter(
      (b) => b.seriesId === seriesRes.body.seriesId,
    );
    assert.equal(occs.length, 2);
    const [first, second] = occs;

    const firstCancel = await server.api(`/api/bookings/${first.id}/cancel`, {
      method: 'POST',
    });
    assert.equal(firstCancel.status, 200);
    assert.deepEqual(firstCancel.body, {
      ok: true,
      id: first.id,
      status: 'cancelled',
      cancelledIds: [first.id],
    });

    const afterFirstCancel = (await server.api('/api/bookings?owner=Nam')).body.filter(
      (b) => b.seriesId === seriesRes.body.seriesId,
    );
    assert.equal(afterFirstCancel.find((b) => b.id === first.id).status, 'cancelled');
    assert.equal(afterFirstCancel.find((b) => b.id === second.id).status, 'booked');

    const recancel = await server.api(`/api/bookings/${first.id}/cancel`, {
      method: 'POST',
    });
    assert.equal(recancel.status, 200);
    assert.deepEqual(recancel.body, {
      ok: true,
      id: first.id,
      status: 'cancelled',
      cancelledIds: [],
    });
  });

  it('falls back to cancelling only that single booking when scope is following on a non-series booking', async () => {
    for (const date of ['2032-06-15', '2032-06-22']) {
      const res = await server.api('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({
          roomId: 2,
          owner: 'Nam',
          title: 'Lịch đơn lẻ',
          date,
          startTime: '11:00',
          endTime: '12:00',
        }),
      });
      assert.equal(res.status, 201);
    }

    const singles = (await server.api('/api/bookings?owner=Nam')).body.filter(
      (b) => b.title === 'Lịch đơn lẻ' && (b.date === '2032-06-15' || b.date === '2032-06-22'),
    );
    assert.equal(singles.length, 2);
    const [first, second] = singles;
    assert.equal(first.seriesId, null);

    const cancelRes = await server.api(`/api/bookings/${first.id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({scope: 'following'}),
    });
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(cancelRes.body, {
      ok: true,
      id: first.id,
      status: 'cancelled',
      cancelledIds: [first.id],
    });

    const after = (await server.api('/api/bookings?owner=Nam')).body;
    assert.equal(after.find((b) => b.id === first.id).status, 'cancelled');
    assert.equal(after.find((b) => b.id === second.id).status, 'booked');
  });

  it('returns 409 when cancelling with scope following and all remaining booked occurrences have started or passed', async () => {
    const todayVN = getCurrentLocalDateTime().date;
    const pastStart = addDaysISO(todayVN, -14);

    const seriesRes = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 3,
        owner: 'Nam',
        title: 'Chuỗi đã qua hết',
        date: pastStart,
        startTime: '09:00',
        endTime: '10:00',
        repeatWeekly: true,
        weeks: 2,
      }),
    });
    assert.equal(seriesRes.status, 201);

    const occs = (await server.api('/api/bookings?owner=Nam')).body.filter(
      (b) => b.seriesId === seriesRes.body.seriesId,
    );
    assert.equal(occs.length, 2);

    const cancelRes = await server.api(`/api/bookings/${occs[0].id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({scope: 'following'}),
    });
    assert.equal(cancelRes.status, 409);
    assert.deepEqual(cancelRes.body, {error: 'Không thể hủy lịch đã bắt đầu hoặc đã qua'});

    const after = (await server.api('/api/bookings?owner=Nam')).body.filter(
      (b) => b.seriesId === seriesRes.body.seriesId,
    );
    for (const occ of after) {
      assert.equal(occ.status, 'booked');
    }
  });
});

describe('PATCH /api/bookings/:id/reschedule edge cases & unmatched /api/* 404', () => {
  let server;
  before(async () => {
    server = await startServer();
  });
  after(async () => {
    await server.stop();
  });

  it('rejects malformed JSON and empty body on reschedule with 400', async () => {
    const createRes = await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 1,
        owner: 'Nam',
        title: 'Lịch kiểm tra payload đổi giờ',
        date: '2032-07-01',
        startTime: '09:00',
        endTime: '10:00',
      }),
    });
    assert.equal(createRes.status, 201);

    const target = (await server.api('/api/bookings?owner=Nam')).body.find(
      (b) => b.date === '2032-07-01' && b.title === 'Lịch kiểm tra payload đổi giờ',
    );
    assert.ok(target);

    const malformedRes = await server.api(`/api/bookings/${target.id}/reschedule`, {
      method: 'PATCH',
      body: '{bad',
    });
    assert.equal(malformedRes.status, 400);
    assert.deepEqual(malformedRes.body, {error: 'Dữ liệu không hợp lệ'});

    const emptyRes = await server.api(`/api/bookings/${target.id}/reschedule`, {
      method: 'PATCH',
    });
    assert.equal(emptyRes.status, 400);
    assert.deepEqual(emptyRes.body, {error: 'Giờ kết thúc phải sau giờ bắt đầu'});
  });

  it('reschedules into a slot freed by a cancelled booking or occupied in another room and updates room availability', async () => {
    const date = '2032-07-10';
    await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 1,
        owner: 'Hà',
        title: 'Slot sẽ hủy',
        date,
        startTime: '08:00',
        endTime: '09:00',
      }),
    });
    await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 1,
        owner: 'Nam',
        title: 'Lịch cần dời',
        date,
        startTime: '10:00',
        endTime: '11:00',
      }),
    });
    await server.api('/api/bookings', {
      method: 'POST',
      body: JSON.stringify({
        roomId: 2,
        owner: 'Hà',
        title: 'Phòng khác cùng khung chiều',
        date,
        startTime: '13:00',
        endTime: '14:00',
      }),
    });

    const all = (await server.api('/api/bookings')).body;
    const cancelledSlot = all.find((b) => b.date === date && b.title === 'Slot sẽ hủy');
    const target = all.find((b) => b.date === date && b.title === 'Lịch cần dời');
    assert.ok(cancelledSlot);
    assert.ok(target);

    assert.equal((await server.api(`/api/bookings/${cancelledSlot.id}/cancel`, {method: 'POST'})).status, 200);

    const moveToFreed = await server.api(`/api/bookings/${target.id}/reschedule`, {
      method: 'PATCH',
      body: JSON.stringify({startTime: '08:00', endTime: '09:00'}),
    });
    assert.equal(moveToFreed.status, 200);
    assert.deepEqual(moveToFreed.body, {
      ok: true,
      id: target.id,
      startTime: '08:00',
      endTime: '09:00',
    });

    const roomsAfterFirstMove = (await server.api(`/api/rooms?date=${date}`)).body;
    assert.deepEqual(roomsAfterFirstMove.find((r) => r.id === 1).bookedSlots, [
      {startTime: '08:00', endTime: '09:00'},
    ]);

    const moveToOtherRoomSlot = await server.api(`/api/bookings/${target.id}/reschedule`, {
      method: 'PATCH',
      body: JSON.stringify({startTime: '13:00', endTime: '14:00'}),
    });
    assert.equal(moveToOtherRoomSlot.status, 200);
    assert.deepEqual(moveToOtherRoomSlot.body, {
      ok: true,
      id: target.id,
      startTime: '13:00',
      endTime: '14:00',
    });

    const roomsAfterSecondMove = (await server.api(`/api/rooms?date=${date}`)).body;
    assert.deepEqual(roomsAfterSecondMove.find((r) => r.id === 1).bookedSlots, [
      {startTime: '13:00', endTime: '14:00'},
    ]);
    assert.deepEqual(roomsAfterSecondMove.find((r) => r.id === 2).bookedSlots, [
      {startTime: '13:00', endTime: '14:00'},
    ]);
  });

  it('returns 404 for unknown /api/* paths and unsupported HTTP methods on /api/*', async () => {
    const unknownPath = await server.api('/api/unknown');
    assert.equal(unknownPath.status, 404);
    assert.deepEqual(unknownPath.body, {error: 'Không tìm thấy'});

    const unsupportedDelete = await server.api('/api/bookings/1', {method: 'DELETE'});
    assert.equal(unsupportedDelete.status, 404);
    assert.deepEqual(unsupportedDelete.body, {error: 'Không tìm thấy'});

    const unsupportedPut = await server.api('/api/rooms', {method: 'PUT'});
    assert.equal(unsupportedPut.status, 404);
    assert.deepEqual(unsupportedPut.body, {error: 'Không tìm thấy'});
  });
});
