const { DataTypes } = require("sequelize");
const { sequelize } = require("../database");

const DartTransfer = sequelize.define("DartTransfer", {
  id: { type: DataTypes.UUID, primaryKey: true, defaultValue: DataTypes.UUIDV4 },
  idempotencyKey: { type: DataTypes.STRING, allowNull: false, unique: true },
  donorId: { type: DataTypes.INTEGER, allowNull: false },
  recipientId: { type: DataTypes.INTEGER, allowNull: false },
  amount: { type: DataTypes.INTEGER, allowNull: false },
  chatId: { type: DataTypes.BIGINT, allowNull: false },
  expiresAt: { type: DataTypes.DATE, allowNull: false },
  status: { type: DataTypes.STRING, allowNull: false, defaultValue: "pending" },
  transferredAt: DataTypes.DATE,
}, { tableName: "dart_transfers" });

const DartDrawBatch = sequelize.define("DartDrawBatch", {
  id: { type: DataTypes.UUID, primaryKey: true },
  userId: { type: DataTypes.INTEGER, allowNull: false },
  characterIds: { type: DataTypes.ARRAY(DataTypes.INTEGER), allowNull: false },
  status: { type: DataTypes.STRING, allowNull: false },
  delivery: DataTypes.JSONB,
}, { tableName: "dart_draw_batches" });

module.exports = { DartTransfer, DartDrawBatch };
