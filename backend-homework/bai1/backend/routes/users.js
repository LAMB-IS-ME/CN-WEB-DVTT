const express = require("express");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const Role = require("../models/Role");
const { authenticate, requirePermission } = require("../middleware/auth");
const { loadUser, loadRole } = require("../middleware/load");
const { SUPER_ADMIN, missingPermissions, hasRole, isLastSuperAdmin } = require("../utils/rbac");
const {
  fail,
  detail,
  isPlainObject,
  notAllowedFields,
  isObjectId,
  checkEmail,
  checkFullName,
  checkPhone,
  parsePaging,
  parseSort,
  parseKeyword,
  keywordRegex,
  pageMeta,
  userView,
  roleSummary,
} = require("../utils/http");

const router = express.Router();
router.use(authenticate); // mọi endpoint dưới đây đều cần đăng nhập

const PASSWORD_RE = /^(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const normEmail = (e) => String(e).trim().toLowerCase();
const badBody = (res) =>
  fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", [detail("body", "INVALID_TYPE", "Body phải là một object JSON.")]);

// U1. GET /users – danh sách: tìm kiếm, lọc, sắp xếp, phân trang
router.get("/", requirePermission("users:read"), async (req, res) => {
  const q = req.query;
  const details = [];
  const { page, limit } = parsePaging(q, details);
  const sort = parseSort(q.sort || "-createdAt", ["fullName", "email", "createdAt", "lastLoginAt"], details);
  const keyword = parseKeyword(q.q, details);
  if (q.status && !["active", "locked"].includes(q.status)) details.push(detail("status", "INVALID_VALUE", "status phải là active hoặc locked."));
  if (q.roleId && !isObjectId(q.roleId)) details.push(detail("roleId", "INVALID_VALUE", "roleId phải là ObjectId hợp lệ."));
  if (details.length) return fail(res, 400, "INVALID_QUERY_PARAMETER", "Tham số truy vấn không hợp lệ.", details);

  const filter = { status: q.status || { $ne: "deleted" } }; // không bao giờ trả user đã xóa
  if (q.roleId) filter.roles = q.roleId; // mảng chứa phần tử roleId
  if (keyword) {
    const re = { $regex: keywordRegex(keyword), $options: "i" };
    filter.$or = [{ fullName: re }, { email: re }];
  }

  const [items, totalItems] = await Promise.all([
    User.find(filter).sort({ ...sort, _id: 1 }).skip((page - 1) * limit).limit(limit).populate("roles"),
    User.countDocuments(filter),
  ]);
  res.json({ data: items.map(userView), meta: pageMeta(page, limit, totalItems) });
});

// U2. POST /users – tạo người dùng
router.post("/", requirePermission("users:create"), async (req, res) => {
  if (!isPlainObject(req.body)) return badBody(res);
  const body = req.body;

  // 1. Allow-list + kiểm tra từng trường (gom đủ lỗi để Frontend hiển thị dưới từng ô)
  const details = notAllowedFields(body, ["email", "fullName", "phone", "password", "roleIds"]);
  checkEmail(body.email, details);
  checkFullName(body.fullName, details);
  checkPhone(body.phone, details);
  if (typeof body.password !== "string" || !body.password) details.push(detail("password", "REQUIRED", "Mật khẩu không được để trống."));
  else if (!PASSWORD_RE.test(body.password))
    details.push(detail("password", "WEAK_PASSWORD", "Mật khẩu tối thiểu 8 ký tự, có chữ hoa, chữ số và ký tự đặc biệt."));
  if (body.roleIds !== undefined && (!Array.isArray(body.roleIds) || !body.roleIds.every(isObjectId)))
    details.push(detail("roleIds", "INVALID_VALUE", "roleIds phải là mảng ObjectId hợp lệ."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  // 2. Vai trò: có roleIds -> cần roles:assign, mọi role phải tồn tại, không vượt quyền người gọi
  let roles = [];
  const roleIds = [...new Set((body.roleIds || []).map(String))];
  if (roleIds.length) {
    if (!req.permissions.has("roles:assign")) return fail(res, 403, "FORBIDDEN", "Gán vai trò khi tạo người dùng cần quyền roles:assign.");
    roles = await Role.find({ _id: { $in: roleIds } });
    if (roles.length !== roleIds.length) return fail(res, 400, "ROLE_NOT_FOUND", "Có vai trò không tồn tại trong roleIds.");
    const missing = missingPermissions(roles.flatMap((r) => r.permissions), req.permissions);
    if (missing.length)
      return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể gán vai trò có quyền bạn không có: ${missing.join(", ")}.`);
  } else {
    roles = await Role.find({ code: "member" }); // mặc định
  }

  // 3. Email trùng (kể cả tài khoản đã xóa mềm) -> 409; unique index là lưới an toàn
  if (await User.exists({ email: normEmail(body.email) })) return fail(res, 409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.");

  // 4. Tạo – status luôn mặc định active, không nhận từ client
  const user = await User.create({
    email: body.email,
    fullName: body.fullName,
    phone: typeof body.phone === "string" && body.phone.trim() ? body.phone.trim() : null,
    passwordHash: await bcrypt.hash(body.password, 10),
    roles: roles.map((r) => r._id),
  });
  await user.populate("roles");
  res.status(201).location(`${req.baseUrl}/${user._id}`).json(userView(user));
});

// U3. GET /users/:userId – chi tiết
router.get("/:userId", requirePermission("users:read"), loadUser, (req, res) => res.json(userView(req.target)));

// U4. PATCH /users/:userId – cập nhật một phần, khóa/mở khóa
router.patch("/:userId", requirePermission("users:update"), loadUser, async (req, res) => {
  if (!isPlainObject(req.body)) return badBody(res);
  const body = req.body;
  const user = req.target;

  // 1. Allow-list: roles, password, id… -> FIELD_NOT_ALLOWED
  const details = notAllowedFields(body, ["fullName", "phone", "email", "status"]);
  if ("email" in body) checkEmail(body.email, details);
  if ("fullName" in body) checkFullName(body.fullName, details);
  if ("phone" in body) checkPhone(body.phone, details);
  // 2. status chỉ nhận active | locked (xóa phải qua DELETE)
  if ("status" in body && !["active", "locked"].includes(body.status))
    details.push(detail("status", "INVALID_VALUE", "status chỉ nhận active hoặc locked."));
  if (details.length) return fail(res, 400, "VALIDATION_ERROR", "Dữ liệu đầu vào không hợp lệ.", details);

  // 3. Khóa: không tự khóa (BR-03), không khóa super-admin active cuối cùng (BR-04)
  if (body.status === "locked" && user.status !== "locked") {
    if (String(user._id) === String(req.user._id))
      return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự khóa tài khoản của mình.");
    if (await isLastSuperAdmin(user))
      return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể khóa super-admin cuối cùng đang hoạt động.");
  }

  // 4. Đổi email sang email đã tồn tại -> 409
  if ("email" in body) {
    const email = normEmail(body.email);
    if (email !== user.email && (await User.exists({ email, _id: { $ne: user._id } })))
      return fail(res, 409, "EMAIL_ALREADY_EXISTS", "Email đã được sử dụng.");
  }

  // 5. Chỉ gán những trường có trong body (không ghi null cho trường thiếu), save() chạy lại validator
  for (const k of ["fullName", "phone", "email", "status"]) if (k in body) user[k] = body[k];
  if ("phone" in body && typeof body.phone === "string") user.phone = body.phone.trim() || null;
  await user.save();
  res.json(userView(user));
});

// U5. DELETE /users/:userId – xóa mềm
router.delete("/:userId", requirePermission("users:delete"), loadUser, async (req, res) => {
  const user = req.target;
  if (String(user._id) === String(req.user._id))
    return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự xóa tài khoản của mình.");
  if (await isLastSuperAdmin(user)) return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể xóa super-admin cuối cùng đang hoạt động.");

  user.status = "deleted";
  await user.save();
  res.status(204).end();
});

// UR1. GET /users/:userId/roles – vai trò của người dùng
router.get("/:userId/roles", requirePermission("users:read"), loadUser, (req, res) => {
  const data = req.target.roles.filter((r) => r && r.code).map(roleSummary);
  res.json({ data, meta: { totalItems: data.length } });
});

// UR2. PUT /users/:userId/roles/:roleId – gán vai trò (idempotent)
router.put("/:userId/roles/:roleId", requirePermission("roles:assign"), loadUser, loadRole, async (req, res) => {
  const missing = missingPermissions(req.role.permissions, req.permissions);
  if (missing.length)
    return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể gán vai trò '${req.role.code}' vì bạn không có quyền: ${missing.join(", ")}.`);

  await User.updateOne({ _id: req.target._id }, { $addToSet: { roles: req.role._id } }); // không tạo bản trùng
  res.status(204).end();
});

// UR3. DELETE /users/:userId/roles/:roleId – gỡ vai trò (idempotent)
router.delete("/:userId/roles/:roleId", requirePermission("roles:assign"), loadUser, loadRole, async (req, res) => {
  const { target, role } = req;
  const assigned = hasRole(target, role._id);

  // Không tự gỡ vai trò của mình (BR-03)
  if (assigned && String(target._id) === String(req.user._id))
    return fail(res, 403, "SELF_ACTION_FORBIDDEN", "Bạn không thể tự gỡ vai trò của mình.");
  // Chỉ gỡ được vai trò mà mọi quyền của nó mình đều có (BR-02)
  const missing = missingPermissions(role.permissions, req.permissions);
  if (missing.length)
    return fail(res, 403, "PRIVILEGE_ESCALATION", `Không thể gỡ vai trò '${role.code}' vì bạn không có quyền: ${missing.join(", ")}.`);
  // Luôn còn ít nhất 1 super-admin active (BR-04)
  if (assigned && role.code === SUPER_ADMIN && (await isLastSuperAdmin(target)))
    return fail(res, 409, "LAST_SUPER_ADMIN", "Không thể gỡ vai trò của super-admin cuối cùng đang hoạt động.");

  await User.updateOne({ _id: target._id }, { $pull: { roles: role._id } });
  res.status(204).end();
});

module.exports = router;
