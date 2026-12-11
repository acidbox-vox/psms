// ============================================================
//  ตัวเชื่อมระหว่าง "หน้าหลัก app.html" กับหน้าเมนูต่างๆ ที่ถูกเปิดค้างไว้ใน iframe
//  - เปิดหน้าตรงๆ (ไม่ผ่าน app.html) → ไม่ทำอะไรเลย หน้าทำงานเหมือนเดิม
//  - เปิดใน app.html (iframe ชื่อ psms-1..4) → ซ่อนแถบหัว/ปุ่มธีมของหน้านั้น (app.html มีให้แล้ว)
//    แล้วคุยกับ app.html ผ่าน postMessage:
//      หน้า → app : ready (โหลดข้อมูลชุดแรกเสร็จ) · pending (เริ่มส่งบันทึก) · added (เซิร์ฟเวอร์ยืนยันแล้ว) · failed (บันทึกไม่สำเร็จ)
//                  removed (ยกเลิกการบันทึก) · changed (ข้อมูลเปลี่ยน) · newrows (มีแถวใหม่จากคนอื่น) · nav (ขอไปเมนูอื่น)
//      app → หน้า : refresh (ดึงข้อมูลใหม่เงียบๆ) · applyAdded (ใส่รายการ — pending=true คือยังรอเซิร์ฟเวอร์ยืนยัน)
//                  applyRemoved (เอารายการออก) · shown (แท็บถูกเปิดขึ้นมา)
//  หน้าที่อยากรับคำสั่งให้ประกาศ window.psmsRefresh / psmsApplyAdded(items,pending) / psmsApplyRemoved(items,onlyInserted) / psmsShown
// ============================================================
(function () {
  var embedded = false;
  try { embedded = window.top !== window.self && /^psms-\d$/.test(window.name); } catch (e) {}

  var api = {
    embedded: embedded,
    emit: function (type, data) {
      if (!embedded) return;
      try {
        var m = data || {};
        m.psms = 1; m.type = type;
        window.parent.postMessage(m, location.origin);
      } catch (e) {}
    }
  };
  window.psms = api;
  if (!embedded) return;

  var root = document.documentElement;
  root.classList.add('psms-embed');

  // หน้ารายงานเป็นหน้าย่อยของเมนู 2 — เก็บแถบหัว (ชื่อ + ปุ่มกลับ) ไว้ ส่วนหน้าหลัก 4 หน้าซ่อนเพราะ app.html มีเมนูให้แล้ว
  var keepTop = /leave-report\.html/.test(location.pathname);
  var st = document.createElement('style');
  st.textContent = '#dm-btn,#logout-btn{display:none!important}' +
    (keepTop ? '' : '.topbar{display:none!important}') +
    '.psms-embed body{padding-top:' + (keepTop ? '0' : '14px') + '!important}' +
    // ตารางเมนู 2 มีคอลัมน์รายละเอียด จึงขยายให้กว้างขึ้นบนจอใหญ่ (จอมือถือไม่ได้รับผล)
    (/leave-status\.html/.test(location.pathname) ? '.psms-embed .wrap,.psms-embed .topbar{max-width:980px!important}' : '');
  (document.head || root).appendChild(st);

  // ── ส่งสัญญาณ "พร้อม" เมื่อหน้านั้นโหลดข้อมูลชุดแรกเสร็จ (ทุกหน้าเรียก Loader.hide() ตอนนั้น) ──
  var sent = false;
  function ready() { if (sent) return; sent = true; api.emit('ready'); }
  if (window.Loader && typeof window.Loader.hide === 'function') {
    var origHide = window.Loader.hide;
    window.Loader.hide = function () {
      try { origHide.apply(this, arguments); } catch (e) {}
      ready();
    };
  }
  window.addEventListener('load', function () { setTimeout(ready, 8000); });   // กันค้าง: ไม่ว่าอย่างไรก็บอกว่าพร้อมภายใน 8 วิหลังโหลดหน้า

  // ── ลิงก์ไปเมนูอื่น (เช่น "ดูในสถานะจำหน่าย" จากเมนู 1) → ให้ app.html สลับแท็บ แทนการเปลี่ยนหน้าใน iframe นี้ ──
  document.addEventListener('click', function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (/^leave-status\.html/.test(href) && window.name !== 'psms-2') {
      ev.preventDefault();
      api.emit('nav', { tab: 2, url: href });
    }
  }, true);

  // ── คำสั่งจาก app.html ──
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var m = e.data;
    if (!m || m.psms !== 1) return;
    try {
      if (m.type === 'refresh' && typeof window.psmsRefresh === 'function') window.psmsRefresh();
      else if (m.type === 'applyAdded' && typeof window.psmsApplyAdded === 'function') window.psmsApplyAdded(m.items || [], !!m.pending);
      else if (m.type === 'applyRemoved' && typeof window.psmsApplyRemoved === 'function') window.psmsApplyRemoved(m.items || [], !!m.onlyInserted);
      else if (m.type === 'shown' && typeof window.psmsShown === 'function') window.psmsShown();
      else if (m.type === 'hidden' && typeof window.psmsHidden === 'function') window.psmsHidden();
    } catch (err) {}
  });
})();
