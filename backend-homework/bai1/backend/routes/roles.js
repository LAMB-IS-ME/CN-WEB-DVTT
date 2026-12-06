const express = require("express");
const Role = require("../models/Role");
const User = require("../models/User");
const Permission = require("../models/Permission");
const { authenticate, requirePermission } = require("../middleware/auth");
const { loadRole } = require("../middleware/load");
const { missingPermissions } = require("../utils/rbac");
const {
  fail,
  detail,
  isPlainObject,
  notAllowedFields,
  parsePaging,
  parseSort,
  parseKeyword,
  keywordRegex,
  pageMeta,
  roleView,
  permissionView,
} = require("../utils/http");

const router = express.Router();
router.use(authenticate);

const CODE_RE = /^[a-z][a-z0-9-]{2,49}$/;
const badBody = (res) =>
  fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", [detail("body", "INVALID_TYPE", "Body phải là một object JSON.")]);

// Số người dùng (chưa bị xóa) đang mang role
const countUsers = (roleId) => User.countDocuments({ roles: roleId, status: { $ne: "deleted" } });

// Kiểm tra mảng mã quyền: đúng kiểu và tồn tại trong danh mục. Trả về lỗi hoặc null.
async function checkPermissionList(perms) {
  if (!Array.isArray(perms) || !perms.every((p) => typeof p === "string"))
    return { status: 400, code: "VALIDATION_ERROR", details: [detail("permissions", "INVALID_TYPE", "permissions phải là mảng mã quyền.")] };
  const known = new Set((await Permission.find({ code: { $in: perms } })).map((p) => p.code));
  const unknown = [...new Set(perms)].filter((p) => !known.has(p));
  if (unknown.length)
    return {
      status: 400,
      code: "PERMISSION_NOT_FOUND",
      details: unknown.map((p) => detail("permissions", "NOT_FOUND", `Quyền '${p}' không tồn tại.`)),
    };
  return null;
}
const sendCheck = (res, e) =>
  fail(res, e.status, e.code, e.code === "PERMISSION_NOT_FOUND" ? "Có mã quyền không tồn tại trong danh mục." : "Dữ liệu đầu vào không hợp lệ.", e.details);

function checkName(value, details) {
  if (typeof value !== "string" || !value.trim()) return details.push(detail("name", "REQUIRED", "Tên vai trò không được để trống."));
  const len = value.trim().length;
  if (len < 2 || len > 100) details.push(detail("name", "INVALID_VALUE", "Tên vai trò phải từ 2 đến 100 ký tự."));
}
function checkDescription(value, details) {
  if (value !== undefined && value !== null && typeof value !== "string")
    details.push(detail("description", "INVALID_TYPE", "description phải là chuỗi."));
}

// R1. GET /roles – danh sách vai trò
router.get("/", requirePermission("roles:read"), async (req, res) => {
  const q = req.query;
  const details = [];
  const { page, limit } = parsePaging(q, details);
  const sort = parseSort(q.sort || "name", ["name", "code", "createdAt"], details);
  const keyword = parseKeyword(q.q, details);
  if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

  const filter = {};
  if (keyword) {
    const re = { $regex: keywordRegex(keyword), $options: "i" };
    filter.$or = [{ name: re }, { code: re }];
  }
  const [roles, totalItems] = await Promise.all([
    Role.find(filter).sort({ ...sort, _id: 1 }).skip((page - 1) * limit).limit(limit),
    Role.countDocuments(filter),
  ]);
  const counts = await Promise.all(roles.map((r) => countUsers(r._id)));
  res.json({ data: roles.map((r, i) => roleView(r, counts[i])), meta: pageMeta(page, limit, totalItems) });
});

// R2. POST /roles – tạo vai trò
router.post("/", requirePermission("roles:create"), async (req, res) => {
  if (!isPlainObject(req.body)) return badBody(res);
  const body = req.body;
  const details = notAllowedFields(body, ["code", "name", "description", "permissions"]); // isSystem -> FIELD_NOT_ALLOWED
  if (typeof body.code !== "string" || !body.code.trim()) details.push(detail("code", "REQUIRED", "Mã vai trò không được để trống."));
  else if (!CODE_RE.test(body.code.trim()))
    details.push(detail("code", "INVALID_VALUE", "Mã vai trò: chữ thường, số, gạch nối; 3–50 ký tự; bắt đầu bằng chữ."));
  checkName(body.name, details);
  checkDescription(body.description, details);
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const perms = body.permissions === undefined ? [] : body.permissions;
  const bad = await checkPermissionList(perms);
  if (bad) return sendCheck(res, bad);

  // Chỉ được cấp cho vai trò những quyền mình có (BR-02)
  const missing = missingPermissions(perms, req.permissions);
  if (missing.length) return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể cấp quyền bạn không có: ${missing.join(", ")}.`);

  if (await Role.exists({ code: body.code.trim() })) return fail(res, 409, "ROLE_CODE_EXISTS", "Mã vai trò đã tồn tại.");

  const role = await Role.create({
    code: body.code.trim(),
    name: body.name,
    description: typeof body.description === "string" ? body.description.trim() || null : null,
    permissions: [...new Set(perms)],
  });
  res.status(201).location(`${req.baseUrl}/${role._id}`).json(roleView(role, 0));
});

// R3. GET /roles/:roleId – chi tiết
router.get("/:roleId", requirePermission("roles:read"), loadRole, async (req, res) => {
  res.json(roleView(req.role, await countUsers(req.role._id)));
});

// R4. PATCH /roles/:roleId – chỉ sửa name, description
router.patch("/:roleId", requirePermission("roles:update"), loadRole, async (req, res) => {
  if (!isPlainObject(req.body)) return badBody(res);
  const body = req.body;
  const details = notAllowedFields(body, ["name", "description"]); // code, isSystem, permissions -> FIELD_NOT_ALLOWED
  if ("name" in body) checkName(body.name, details);
  checkDescription(body.description, details);
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const role = req.role;
  if ("name" in body) role.name = body.name;
  if ("description" in body) role.description = typeof body.description === "string" ? body.description.trim() || null : null;
  await role.save();
  res.json(roleView(role, await countUsers(role._id)));
});

// R5. DELETE /roles/:roleId – xóa vai trò
router.delete("/:roleId", requirePermission("roles:delete"), loadRole, async (req, res) => {
  const role = req.role;
  if (role.isSystem) return fail(res, 409, "SYSTEM_ROLE_PROTECTED", "Không thể xóa vai trò hệ thống."); // BR-05
  const inUse = await countUsers(role._id);
  if (inUse > 0) return fail(res, 409, "ROLE_IN_USE", `Vai trò đang được gán cho ${inUse} người dùng, hãy gỡ trước khi xóa.`); // BR-06
  await role.deleteOne();
  await User.updateMany({ roles: role._id }, { $pull: { roles: role._id } }); // dọn tham chiếu ở user đã xóa mềm
  res.status(204).end();
});

// RP1. GET /roles/:roleId/permissions – quyền của vai trò
router.get("/:roleId/permissions", requirePermission("roles:read"), loadRole, async (req, res) => {
  const perms = await Permission.find({ code: { $in: req.role.permissions } }).sort({ resource: 1, code: 1 });
  res.json({ data: perms.map(permissionView), meta: { totalItems: perms.length } });
});

// RP2. PUT /roles/:roleId/permissions – thay toàn bộ bộ quyền
router.put("/:roleId/permissions", requirePermission("roles:update"), loadRole, async (req, res) => {
  if (!isPlainObject(req.body)) return badBody(res);
  const details = notAllowedFields(req.body, ["permissions"]);
  if (!("permissions" in req.body)) details.push(detail("permissions", "REQUIRED", "Thiếu permissions."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  const perms = req.body.permissions;
  const bad = await checkPermissionList(perms);
  if (bad) return sendCheck(res, bad);

  const role = req.role;
  if (role.isSystem) return fail(res, 409, "SYSTEM_ROLE_PROTECTED", "Không thể đổi bộ quyền của vai trò hệ thống."); // BR-05

  // Chống leo thang trên phần thay đổi: quyền thêm vào và quyền bị bớt đi đều phải là quyền mình có
  const next = [...new Set(perms)];
  const added = next.filter((p) => !role.permissions.includes(p));
  const removed = role.permissions.filter((p) => !next.includes(p));
  const missing = missingPermissions([...added, ...removed], req.permissions);
  if (missing.length) return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể thêm/bớt quyền bạn không có: ${missing.join(", ")}.`);

  role.permissions = next;
  await role.save();
  res.json(roleView(role, await countUsers(role._id)));
});

module.exports = router;
