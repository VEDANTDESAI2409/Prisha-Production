import { Router } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { getMongoReport } from '../db/mongo/domains/reports';
import { requireAdmin } from '../middleware/auth';
import { resolveDateRange, todayIST } from '../utils/dates';

const router = Router();
router.use(requireAdmin);

router.get('/:reportType', async (req, res, next) => {
  try {
    const preset = String(req.query.preset || 'all');
    const range = resolveDateRange(
      preset,
      req.query.startDate ? String(req.query.startDate) : undefined,
      req.query.endDate ? String(req.query.endDate) : undefined
    );
    const data = await getMongoReport(req.params.reportType, {
      startDate: range.startDate, endDate: range.endDate,
      category: req.query.category ? String(req.query.category) : undefined,
      search: req.query.search ? String(req.query.search) : undefined,
    });
    res.json({ ...data, range });
  } catch (err) {
    next(err);
  }
});

router.get('/:reportType/export', async (req, res, next) => {
  try {
    const format = String(req.query.format || 'xlsx').toLowerCase();
    const preset = String(req.query.preset || 'all');
    const range = resolveDateRange(
      preset,
      req.query.startDate ? String(req.query.startDate) : undefined,
      req.query.endDate ? String(req.query.endDate) : undefined
    );
    const data = await getMongoReport(req.params.reportType, {
      startDate: range.startDate, endDate: range.endDate,
      category: req.query.category ? String(req.query.category) : undefined,
      search: req.query.search ? String(req.query.search) : undefined,
    });

    const filenameBase = `prisha-${data.reportType}-${todayIST()}`;

    if (format === 'csv') {
        const esc = (v: unknown) => {
          let s = String(v ?? '');
          if (/^[\s\u0000-\u001f]*[=+@-]/.test(s)) s = `'${s}`;
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [
        data.columns.map(c => esc(c.label)).join(','),
        ...data.rows.map(r => data.columns.map(c => esc(r[c.key])).join(',')),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.csv"`);
      return res.send(lines.join('\n'));
    }

    if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.pdf"`);
      const doc = new PDFDocument({ margin: 36, size: 'A4', layout: 'landscape' });
      doc.pipe(res);

      doc.fontSize(16).fillColor('#111111').text(`PRISHA PRODUCTION — ${data.title}`);
      doc.fontSize(9).fillColor('#555555').text(`Period: ${range.label}${range.startDate ? ` (${range.startDate} to ${range.endDate})` : ''} | Generated: ${todayIST()} (IST)`);
      doc.moveDown(0.6);

      // Summary strip
      const summaryText = Object.entries(data.summary)
        .map(([k, v]) => `${k}: ${v}`)
        .join('   |   ');
      doc.fontSize(9).fillColor('#111111').text(summaryText);
      doc.moveDown(0.8);

      const pageWidth = doc.page.width - 72;
      const colWidth = pageWidth / Math.max(1, data.columns.length);

      // Header row
      let y = doc.y;
      doc.rect(36, y, pageWidth, 20).fill('#242424');
      doc.fillColor('#FFFFFF').fontSize(8);
      data.columns.forEach((c, idx) => {
        doc.text(c.label, 40 + idx * colWidth, y + 6, { width: colWidth - 6, ellipsis: true });
      });
      y += 22;

      doc.fillColor('#171717').fontSize(8);
      for (const row of data.rows) {
        if (y > doc.page.height - 50) {
          doc.addPage({ margin: 36, size: 'A4', layout: 'landscape' });
          y = 36;
        }
        data.columns.forEach((c, idx) => {
          doc.text(String(row[c.key] ?? ''), 40 + idx * colWidth, y + 3, {
            width: colWidth - 6,
            ellipsis: true,
          });
        });
        y += 18;
      }

      doc.end();
      return;
    }

    // Default: Excel (.xlsx)
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(data.title.slice(0, 31));
    ws.addRow([`Prisha Production — ${data.title}`]);
    ws.addRow([`Period: ${range.label}`, range.startDate || '', range.endDate || '']);
    ws.addRow([]);
    ws.addRow(data.columns.map(c => c.label));
    for (const r of data.rows) {
      ws.addRow(data.columns.map(c => r[c.key] ?? ''));
    }
    ws.addRow([]);
    ws.addRow(['Summary', ...Object.entries(data.summary).map(([k, v]) => `${k}: ${v}`)]);

    ws.columns.forEach(col => {
      col.width = 18;
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    next(err);
  }
});

export default router;
