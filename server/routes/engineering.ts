/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { prisma, pool } from '../db';
import { broadcastChange, invalidateAllDataCache } from '../events';
import { requireAuth, requireRole, checkUserProjectAccess } from '../middleware/auth';

export const engineeringRouter = Router();

// Apply base authentication on all engineering endpoints
engineeringRouter.use((req: Request, res: Response, next) => {
  const engineeringPaths = ['/permits', '/documents', '/change-orders', '/rfis'];
  const matches = engineeringPaths.some(p => req.path === p || req.path.startsWith(`${p}/`));
  if (matches) {
    return requireAuth(req, res, next);
  }
  return next();
});

// ============================================================================
// GOVERNMENT PERMITS (PEZA, MACEA, CITY HALL, FDAS, ELECTRICAL)
// ============================================================================

// GET /api/permits
engineeringRouter.get('/permits', async (req: Request, res: Response) => {
  try {
    const dbPermits = await pool.query('SELECT * FROM government_permits ORDER BY expiry_date ASC NULLS LAST, created_at DESC');
    const permits = (dbPermits.rows || []).map(p => ({
      id: p.id,
      projectId: p.project_id,
      projectName: p.project_name,
      permitName: p.permit_name,
      permitType: p.permit_type,
      issuingAgency: p.issuing_agency,
      referenceNo: p.reference_no,
      status: p.status,
      applicationDate: p.application_date ? (p.application_date instanceof Date ? p.application_date.toISOString().split('T')[0] : String(p.application_date).split('T')[0]) : null,
      approvalDate: p.approval_date ? (p.approval_date instanceof Date ? p.approval_date.toISOString().split('T')[0] : String(p.approval_date).split('T')[0]) : null,
      expiryDate: p.expiry_date ? (p.expiry_date instanceof Date ? p.expiry_date.toISOString().split('T')[0] : String(p.expiry_date).split('T')[0]) : null,
      notes: p.notes || '',
      documentUrl: p.document_url || '',
      createdAt: p.created_at ? (p.created_at instanceof Date ? p.created_at.toISOString() : String(p.created_at)) : new Date().toISOString(),
    }));
    res.json(permits);
  } catch (error) {
    console.error('Error fetching permits:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// POST /api/permits
engineeringRouter.post('/permits', requireRole(['ADMIN', 'ENGINEER']), async (req: Request, res: Response) => {
  try {
    const {
      projectName,
      permitName,
      permitType,
      issuingAgency,
      referenceNo,
      status,
      applicationDate,
      approvalDate,
      expiryDate,
      notes,
      documentUrl
    } = req.body;

    if (!projectName || !permitName || !permitType || !issuingAgency) {
      return res.status(400).json({ error: 'Missing required permit fields' });
    }

    const id = `PMT-${Date.now().toString().slice(-6)}`;
    await pool.query(
      `INSERT INTO government_permits 
       (id, project_name, permit_name, permit_type, issuing_agency, reference_no, status, application_date, approval_date, expiry_date, notes, document_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        id,
        projectName,
        permitName,
        permitType,
        issuingAgency,
        referenceNo || null,
        status || 'PENDING',
        applicationDate || null,
        approvalDate || null,
        expiryDate || null,
        notes || '',
        documentUrl || ''
      ]
    );

    await prisma.processAuditLog.create({
      data: {
        entityType: 'CIVIL_WORKS',
        entityId: id,
        action: 'PERMIT_FILED',
        actorName: 'Compliance Officer',
        actorRole: 'ADMIN',
        details: `Filed permit application "${permitName}" (${permitType}) for ${projectName}. Agency: ${issuingAgency}`,
      }
    }).catch(() => {});

    broadcastChange('permits');
    broadcastChange('auditLogs');
    invalidateAllDataCache();
    res.json({ success: true, id });
  } catch (error) {
    console.error('Error creating permit:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// PATCH /api/permits/:id
engineeringRouter.patch('/permits/:id', requireRole(['ADMIN', 'ENGINEER']), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { 
      permitName, 
      projectName, 
      permitType, 
      issuingAgency, 
      referenceNo, 
      status, 
      applicationDate, 
      approvalDate, 
      expiryDate, 
      notes, 
      documentUrl 
    } = req.body;

    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (permitName !== undefined) { updates.push(`permit_name = $${idx++}`); values.push(permitName); }
    if (projectName !== undefined) { updates.push(`project_name = $${idx++}`); values.push(projectName); }
    if (permitType !== undefined) { updates.push(`permit_type = $${idx++}`); values.push(permitType); }
    if (issuingAgency !== undefined) { updates.push(`issuing_agency = $${idx++}`); values.push(issuingAgency); }
    if (referenceNo !== undefined) { updates.push(`reference_no = $${idx++}`); values.push(referenceNo); }
    if (status !== undefined) { updates.push(`status = $${idx++}`); values.push(status); }
    if (applicationDate !== undefined) { updates.push(`application_date = $${idx++}`); values.push(applicationDate || null); }
    if (approvalDate !== undefined) { updates.push(`approval_date = $${idx++}`); values.push(approvalDate || null); }
    if (expiryDate !== undefined) { updates.push(`expiry_date = $${idx++}`); values.push(expiryDate || null); }
    if (notes !== undefined) { updates.push(`notes = $${idx++}`); values.push(notes); }
    if (documentUrl !== undefined) { updates.push(`document_url = $${idx++}`); values.push(documentUrl); }

    if (updates.length > 0) {
      values.push(id);
      await pool.query(`UPDATE government_permits SET ${updates.join(', ')} WHERE id = $${idx}`, values);
    }

    broadcastChange('permits');
    res.json({ success: true, id });
  } catch (error) {
    console.error('Error updating permit:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// DELETE /api/permits/:id
engineeringRouter.delete('/permits/:id', requireRole(['ADMIN']), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM government_permits WHERE id = $1', [id]);
    broadcastChange('permits');
    res.json({ success: true });
  } catch (error) {
    console.error('Error deleting permit:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// ENGINEERING BLUEPRINTS & CAD DOCUMENTS
// ============================================================================

// GET /api/documents
engineeringRouter.get('/documents', async (req: Request, res: Response) => {
  try {
    const docs = await prisma.projectDocument.findMany({ orderBy: { createdAt: 'desc' } });
    res.json(docs);
  } catch (error) {
    console.error('Error fetching documents:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// POST /api/documents
engineeringRouter.post('/documents', requireRole(['ADMIN', 'ENGINEER']), async (req: Request, res: Response) => {
  const { title, category, fileUrl, fileSize, version, status, uploadedBy, notes } = req.body;
  
  // Validate maximum database limit (50 MB)
  const { parseFileSizeToBytes, MAX_DOCUMENT_SIZE_BYTES, MAX_DOCUMENT_SIZE_LABEL } = await import('./documents');
  const sizeInBytes = parseFileSizeToBytes(fileSize);
  const payloadUrlBytes = typeof fileUrl === 'string' ? Buffer.byteLength(fileUrl, 'utf8') : 0;
  if (sizeInBytes > MAX_DOCUMENT_SIZE_BYTES || payloadUrlBytes > MAX_DOCUMENT_SIZE_BYTES) {
    return res.status(413).json({
      error: `File payload exceeds maximum database capacity of ${MAX_DOCUMENT_SIZE_LABEL} (52,428,800 bytes). Please compress or optimize the document.`
    });
  }

  try {
    const cleanCategory = typeof category === 'string' && category.trim() ? category.trim().slice(0, 80) : 'CAD_DRAWING';
    const doc = await prisma.projectDocument.create({
      data: {
        title,
        category: cleanCategory,
        fileUrl,
        fileSize: fileSize || '2.4 MB',
        version: version || '1.0',
        status: status || 'IN_REVIEW',
        uploadedBy: uploadedBy || req.user?.name || 'Operations Manager',
        notes,
      }
    });

    await prisma.processAuditLog.create({
      data: {
        entityType: 'TITLING',
        entityId: doc.id,
        action: 'DOCUMENT_UPLOADED',
        actorName: uploadedBy || req.user?.name || 'Operations Manager',
        actorRole: req.user?.role || 'ADMIN',
        details: `Uploaded ${doc.category} document: "${doc.title}" (v${doc.version}).`,
      }
    });

    invalidateAllDataCache();
    broadcastChange('documents');
    broadcastChange('auditLogs');
    res.json(doc);
  } catch (error) {
    console.error('Error creating document:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// PUT /api/documents/:id
engineeringRouter.put('/documents/:id', requireRole(['ADMIN', 'ENGINEER']), async (req: Request, res: Response) => {
  const { id } = req.params;
  const { title, category, fileUrl, fileSize, version, status, uploadedBy, notes } = req.body;
  try {
    const doc = await prisma.projectDocument.update({
      where: { id },
      data: {
        title,
        category,
        version,
        status,
        notes,
        ...(fileUrl ? { fileUrl } : {}),
        ...(fileSize ? { fileSize } : {}),
      }
    });

    await prisma.processAuditLog.create({
      data: {
        entityType: 'TITLING',
        entityId: doc.id,
        action: 'DOCUMENT_UPDATED',
        actorName: uploadedBy || 'Mauro R. Principe Jr.',
        actorRole: 'ADMIN',
        details: `Updated document "${doc.title}" (v${doc.version}, status: ${doc.status}).`,
      }
    });

    broadcastChange('documents');
    broadcastChange('auditLogs');
    res.json(doc);
  } catch (error) {
    console.error('Error updating document:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// DELETE /api/documents/:id
engineeringRouter.delete('/documents/:id', requireRole(['ADMIN', 'ENGINEER']), async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const existing = await prisma.projectDocument.findUnique({ where: { id } });
    await prisma.projectDocument.deleteMany({ where: { id } });

    // Best-effort cleanup of local uploaded file if stored under /uploads/
    if (existing?.fileUrl && existing.fileUrl.startsWith('/uploads/')) {
      try {
        const fs = await import('fs');
        const path = await import('path');
        const relPath = existing.fileUrl.replace(/^\/+/, '');
        const fullPath = path.resolve(process.cwd(), 'public', relPath);
        const uploadsRoot = path.resolve(process.cwd(), 'public', 'uploads');
        if (fullPath.startsWith(uploadsRoot) && fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
      } catch { /* non-fatal file cleanup */ }
    }

    await prisma.processAuditLog.create({
      data: {
        entityType: 'TITLING',
        entityId: id,
        action: 'DOCUMENT_DELETED',
        actorName: req.user?.name || 'Operations Manager',
        actorRole: req.user?.role || 'ADMIN',
        details: `Deleted project document "${existing?.title || id}".`,
      }
    }).catch(() => {});

    invalidateAllDataCache();
    broadcastChange('documents');
    broadcastChange('auditLogs');
    res.json({ success: true, id });
  } catch (error) {
    console.error('Error deleting document:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// CHANGE ORDERS REST API
// ============================================================================

let changeOrderColumnsEnsured = false;
async function ensureChangeOrderProjectColumns() {
  if (changeOrderColumnsEnsured) return;
  try {
    await pool.query(`
      ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS project_id TEXT;
      ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS project_name TEXT;
      ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP WITH TIME ZONE;
      ALTER TABLE change_orders ADD COLUMN IF NOT EXISTS cancelled_by TEXT;
    `);
    changeOrderColumnsEnsured = true;
  } catch (err) {
    console.warn('Could not verify change_orders project columns:', err);
  }
}

function mapChangeOrderRow(c: any) {
  const createdIso =
    c.createdAt instanceof Date
      ? c.createdAt.toISOString()
      : c.createdAt
        ? new Date(c.createdAt).toISOString()
        : new Date().toISOString();
  const projectNameFromJustification =
    typeof c.justification === 'string'
      ? (c.justification.match(/^\[([^\]]+)\]/)?.[1]?.trim() || '')
      : '';
  const cancelledAtIso =
    c.cancelled_at instanceof Date
      ? c.cancelled_at.toISOString()
      : c.cancelled_at
        ? new Date(c.cancelled_at).toISOString()
        : null;
  return {
    id: c.id,
    orderNumber: c.orderNumber,
    title: c.title,
    projectId: c.project_id || c.projectId || undefined,
    projectName: c.project_name || c.projectName || projectNameFromJustification || '',
    contractorName: c.contractorName,
    requestedAmount: Number(c.requestedAmount || 0),
    approvedAmount: c.approvedAmount !== null && c.approvedAmount !== undefined ? Number(c.approvedAmount) : null,
    status: c.status || 'PENDING',
    justification: c.justification || '',
    approvedBy: c.approvedBy || '',
    cancelledAt: cancelledAtIso,
    cancelledBy: c.cancelled_by || null,
    submittedDate: createdIso.split('T')[0],
    createdAt: createdIso,
  };
}

async function generateNextChangeOrderNumber(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `CO-${year}-`;
  const existingRes = await pool.query(
    `SELECT "orderNumber" FROM change_orders WHERE "orderNumber" LIKE $1`,
    [`${prefix}%`]
  );
  let maxSeq = 0;
  for (const row of existingRes.rows || []) {
    const numStr = String(row.orderNumber || '').slice(prefix.length);
    const parsed = parseInt(numStr, 10);
    if (!Number.isNaN(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

// GET /api/change-orders
engineeringRouter.get('/change-orders', async (req: Request, res: Response) => {
  try {
    await ensureChangeOrderProjectColumns();
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';

    const conditions: string[] = [];
    const params: any[] = [];
    if (projectId && projectId !== 'ALL') {
      params.push(projectId);
      conditions.push(`project_id = $${params.length}`);
    }
    if (status && status !== 'ALL') {
      params.push(status);
      conditions.push(`UPPER(status) = $${params.length}`);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const dbRes = await pool.query(
      `SELECT * FROM change_orders ${whereSql} ORDER BY "createdAt" DESC`,
      params
    );
    res.json((dbRes.rows || []).map(mapChangeOrderRow));
  } catch (error) {
    console.error('Error fetching change orders:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// POST /api/change-orders
engineeringRouter.post('/change-orders', requireRole(['ADMIN', 'ENGINEER', 'FINANCE']), async (req: Request, res: Response) => {
  try {
    await ensureChangeOrderProjectColumns();
    const {
      title,
      contractorName,
      tradeContractor,
      requestedAmount,
      justification,
      projectId,
      project_id,
      projectName,
      project_name,
      status,
    } = req.body || {};

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    const numericAmount = Number(requestedAmount);
    if (!cleanTitle || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ error: 'Variation title and a valid requested amount (> 0) are required.' });
    }

    let resolvedProjectId = typeof (projectId || project_id) === 'string' ? String(projectId || project_id).trim() : '';
    let resolvedProjectName = typeof (projectName || project_name) === 'string' ? String(projectName || project_name).trim() : '';

    if (resolvedProjectId && !resolvedProjectName) {
      const pRes = await pool.query('SELECT name FROM commercial_projects WHERE id = $1 LIMIT 1', [resolvedProjectId]).catch(() => ({ rows: [] }));
      if (pRes.rows[0]?.name) resolvedProjectName = String(pRes.rows[0].name);
    } else if (!resolvedProjectId && resolvedProjectName) {
      const pRes = await pool.query('SELECT id FROM commercial_projects WHERE LOWER(name) = LOWER($1) LIMIT 1', [resolvedProjectName]).catch(() => ({ rows: [] }));
      if (pRes.rows[0]?.id) resolvedProjectId = String(pRes.rows[0].id);
    }

    const cleanContractor = String(contractorName || tradeContractor || 'SolidFoundations Engineering').trim();
    const cleanJustification = typeof justification === 'string' ? justification.trim() : '';
    const cleanStatus = ['PENDING', 'APPROVED', 'REJECTED'].includes(String(status || '').toUpperCase())
      ? String(status).toUpperCase()
      : 'PENDING';

    const nextOrderNumber = await generateNextChangeOrderNumber();
    const newId = crypto.randomUUID();

    const insertRes = await pool.query(
      `INSERT INTO change_orders (
        id, "orderNumber", title, "contractorName", "requestedAmount",
        "approvedAmount", status, justification, "approvedBy",
        project_id, project_name, "createdAt", "updatedAt"
      ) VALUES (
        $1, $2, $3, $4, $5,
        NULL, $6, $7, NULL,
        $8, $9, NOW(), NOW()
      ) RETURNING *`,
      [
        newId,
        nextOrderNumber,
        cleanTitle,
        cleanContractor,
        numericAmount,
        cleanStatus,
        cleanJustification,
        resolvedProjectId || null,
        resolvedProjectName || null,
      ]
    );

    const created = mapChangeOrderRow(insertRes.rows[0]);
    invalidateAllDataCache();
    broadcastChange('changeOrders');
    return res.status(201).json(created);
  } catch (error: any) {
    console.error('Error creating change order:', error);
    return res.status(500).json({ error: error?.message || 'Failed to create change order.' });
  }
});

// PATCH /api/change-orders/:id/cancel — Withdraw / Cancel a PENDING change order (non-destructive)
engineeringRouter.patch('/change-orders/:id/cancel', requireRole(['ADMIN', 'ENGINEER', 'FINANCE']), async (req: Request, res: Response) => {
  try {
    await ensureChangeOrderProjectColumns();
    const { id } = req.params;
    const existingRes = await pool.query('SELECT * FROM change_orders WHERE id = $1 LIMIT 1', [id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Change order not found.' });
    }

    const current = existingRes.rows[0];
    const currentStatus = String(current.status || '').toUpperCase();
    if (currentStatus !== 'PENDING') {
      return res.status(400).json({
        error: 'Approved or finalized change orders cannot be cancelled; issue a reversing change order instead.'
      });
    }

    const actorId = req.user?.id || 'usr-eng';
    const actorRole = req.user?.role || 'ENGINEER';
    const actorName = req.user?.name || 'Authorized Officer';

    const updateRes = await pool.query(
      `UPDATE change_orders
       SET status = 'CANCELLED',
           cancelled_at = NOW(),
           cancelled_by = $1,
           "updatedAt" = NOW()
       WHERE id = $2
       RETURNING *`,
      [actorName, id]
    );

    const updated = mapChangeOrderRow(updateRes.rows[0]);

    try {
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const nowIso = new Date().toISOString();
      const amountStr = Number(updated.requestedAmount || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      await prisma.processAuditLog.create({
        data: {
          entityType: 'CIVIL_WORKS',
          entityId: id,
          action: 'CHANGE_ORDER_CANCELLED',
          actorName,
          actorRole,
          details: `Change order ${updated.orderNumber} ("${updated.title}") was withdrawn/cancelled while PENDING. Requested Amount: ₱${amountStr}. [User: ${actorId}, Role: ${actorRole}, IP: ${clientIp}, Timestamp: ${nowIso}]`,
        }
      });
      broadcastChange('auditLogs');
    } catch (auditErr: any) {
      console.warn('Process audit log error for change order cancel:', auditErr?.message);
    }

    invalidateAllDataCache();
    broadcastChange('changeOrders');
    return res.json(updated);
  } catch (error) {
    console.error('Error cancelling change order:', error);
    return res.status(500).json({ error: 'Failed to cancel change order.' });
  }
});

// PATCH /api/change-orders/:id
engineeringRouter.patch('/change-orders/:id', requireRole(['ADMIN', 'FINANCE', 'ENGINEER']), async (req: Request, res: Response) => {
  try {
    await ensureChangeOrderProjectColumns();
    const { id } = req.params;
    const { status, approvedAmount, approvedBy } = req.body;

    // Enforce strict PENDING-only guard if transitioning to CANCELLED via PATCH /:id
    if (String(status || '').toUpperCase() === 'CANCELLED') {
      const existingRes = await pool.query('SELECT * FROM change_orders WHERE id = $1 LIMIT 1', [id]);
      if (existingRes.rows.length === 0) {
        return res.status(404).json({ error: 'Change order not found.' });
      }
      if (String(existingRes.rows[0].status || '').toUpperCase() !== 'PENDING') {
        return res.status(400).json({
          error: 'Approved or finalized change orders cannot be cancelled; issue a reversing change order instead.'
        });
      }
      const actorName = req.user?.name || approvedBy || 'Authorized Officer';
      const updateRes = await pool.query(
        `UPDATE change_orders
         SET status = 'CANCELLED',
             cancelled_at = NOW(),
             cancelled_by = $1,
             "updatedAt" = NOW()
         WHERE id = $2
         RETURNING *`,
        [actorName, id]
      );
      invalidateAllDataCache();
      broadcastChange('changeOrders');
      return res.json(mapChangeOrderRow(updateRes.rows[0]));
    }

    // PM / Site Engineer restriction: Cannot approve change order fund releases >= ₱1,000,000
    if (status === 'APPROVED' && (req.user?.role === 'ENGINEER' || req.user?.role === 'PROJECT_MANAGER')) {
      const currentOrder = await prisma.changeOrder.findUnique({ where: { id } });
      const targetAmount = approvedAmount !== undefined && approvedAmount !== null ? Number(approvedAmount) : Number(currentOrder?.requestedAmount || 0);
      if (targetAmount >= 1000000) {
        return res.status(403).json({
          error: 'Requires Corporate Executive Sign-Off: Site Engineers and Project Managers cannot approve change order fund releases ≥ ₱1,000,000.'
        });
      }
    }

    const data: any = {};
    if (status !== undefined) data.status = status;
    if (approvedAmount !== undefined) data.approvedAmount = approvedAmount === null ? null : Number(approvedAmount);
    if (approvedBy !== undefined) data.approvedBy = approvedBy;

    const updated = await prisma.changeOrder.update({
      where: { id },
      data
    });

    // Append to centralized Process Audit Log
    try {
      const actorId = req.user?.id || 'usr-eng';
      const actorRole = req.user?.role || 'ENGINEER';
      const actorName = req.user?.name || approvedBy || 'Authorized Officer';
      const clientIp = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const nowIso = new Date().toISOString();
      const amountStr = Number(updated.approvedAmount || updated.requestedAmount || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

      await prisma.processAuditLog.create({
        data: {
          entityType: 'CIVIL_WORKS',
          entityId: id,
          action: `CHANGE_ORDER_${status || 'UPDATED'}`,
          actorName,
          actorRole,
          details: `Change order ${updated.orderNumber} ("${updated.title}") transitioned to ${status || 'UPDATED'}. Amount: ₱${amountStr}. [User: ${actorId}, Role: ${actorRole}, IP: ${clientIp}, Timestamp: ${nowIso}]`,
        }
      });
      broadcastChange('auditLogs');
    } catch (auditErr: any) {
      console.warn('Process audit log error for change order patch:', auditErr?.message);
    }

    broadcastChange('changeOrders');
    invalidateAllDataCache();
    res.json(updated);
  } catch (error) {
    console.error('Error updating change order:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// ============================================================================
// RFI (REQUEST FOR INFORMATION) REST API
// ============================================================================

// GET /api/rfis
engineeringRouter.get('/rfis', async (req: Request, res: Response) => {
  try {
    const dbRfisRes = await pool.query('SELECT * FROM project_rfis ORDER BY created_at DESC');
    const rfis = (dbRfisRes.rows || []).map((r: any) => ({
      id: r.id,
      rfiNumber: r.rfi_number,
      projectId: r.project_id,
      projectName: r.project_name,
      subject: r.subject,
      question: r.question,
      suggestedSolution: r.suggested_solution,
      answer: r.answer,
      status: r.status,
      priority: r.priority,
      assignedTo: r.assigned_to,
      submittedBy: r.submitted_by,
      drawingRef: r.drawing_ref,
      dueDate: r.due_date ? (r.due_date instanceof Date ? r.due_date.toISOString().split('T')[0] : String(r.due_date).split('T')[0]) : undefined,
      createdAt: r.created_at ? (r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at)) : undefined,
      updatedAt: r.updated_at ? (r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at)) : undefined,
    }));
    res.json(rfis);
  } catch (error) {
    console.error('Error fetching RFIs:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// POST /api/rfis
engineeringRouter.post('/rfis', requireRole(['ADMIN', 'ENGINEER']), async (req: Request, res: Response) => {
  try {
    const { rfiNumber, projectId, projectName, subject, question, suggestedSolution, priority, assignedTo, submittedBy, drawingRef, dueDate } = req.body;
    if (!subject || !question) {
      return res.status(400).json({ error: 'Subject and question are required' });
    }

    const id = `RFI-${Date.now().toString().slice(-6)}`;
    const countRes = await pool.query('SELECT count(*) FROM project_rfis');
    const num = rfiNumber || `RFI-${new Date().getFullYear()}-${String(parseInt(countRes.rows[0].count, 10) + 1).padStart(3, '0')}`;

    await pool.query(
      `INSERT INTO project_rfis 
       (id, rfi_number, project_id, project_name, subject, question, suggested_solution, status, priority, assigned_to, submitted_by, drawing_ref, due_date, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'OPEN', $8, $9, $10, $11, $12, NOW(), NOW())`,
      [
        id, 
        num, 
        projectId || null, 
        projectName || 'Commercial Fit-Out Site', 
        subject, 
        question, 
        suggestedSolution || null, 
        priority || 'MEDIUM', 
        assignedTo || 'Site Architect', 
        submittedBy || 'Project Manager', 
        drawingRef || null, 
        dueDate ? new Date(dueDate) : null
      ]
    );

    broadcastChange('rfis');
    invalidateAllDataCache();
    res.json({ success: true, id, rfiNumber: num });
  } catch (error) {
    console.error('Error submitting RFI:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// PATCH /api/rfis/:id
engineeringRouter.patch('/rfis/:id', requireRole(['ADMIN', 'ENGINEER']), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { answer, status, priority, assignedTo, suggestedSolution } = req.body;

    const updates: string[] = ['updated_at = NOW()'];
    const values: any[] = [];
    let idx = 1;

    if (answer !== undefined) { updates.push(`answer = $${idx++}`); values.push(answer); }
    if (status !== undefined) { updates.push(`status = $${idx++}`); values.push(status); }
    if (priority !== undefined) { updates.push(`priority = $${idx++}`); values.push(priority); }
    if (assignedTo !== undefined) { updates.push(`assigned_to = $${idx++}`); values.push(assignedTo); }
    if (suggestedSolution !== undefined) { updates.push(`suggested_solution = $${idx++}`); values.push(suggestedSolution); }

    if (updates.length > 1) {
      values.push(id);
      await pool.query(`UPDATE project_rfis SET ${updates.join(', ')} WHERE id = $${idx}`, values);
    }

    broadcastChange('rfis');
    invalidateAllDataCache();
    res.json({ success: true, id });
  } catch (error) {
    console.error('Error updating RFI:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});
