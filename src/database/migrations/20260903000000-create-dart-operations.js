"use strict";

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const userReference = {
        type: Sequelize.INTEGER, allowNull: false,
        references: { model: "users", key: "id" }, onDelete: "RESTRICT",
      };
      const timestamps = {
        createdAt: { type: Sequelize.DATE, allowNull: false },
        updatedAt: { type: Sequelize.DATE, allowNull: false },
      };
      await queryInterface.addColumn("dart_players", "dartsReserved", {
        type: Sequelize.INTEGER, allowNull: false, defaultValue: 0,
      }, { transaction });
      await queryInterface.sequelize.query(
        `ALTER TABLE dart_players ADD CONSTRAINT dart_balance_with_reservations
          CHECK ("dartsReserved" >= 0 AND "dartsAvailable"::bigint + "dartsReserved" <= 2147483647)`,
        { transaction },
      );
      await queryInterface.createTable("dart_transfers", {
        id: { type: Sequelize.UUID, primaryKey: true },
        idempotencyKey: { type: Sequelize.STRING, allowNull: false, unique: true },
        donorId: userReference,
        recipientId: userReference,
        amount: { type: Sequelize.INTEGER, allowNull: false },
        chatId: { type: Sequelize.BIGINT, allowNull: false },
        expiresAt: { type: Sequelize.DATE, allowNull: false },
        status: { type: Sequelize.STRING, allowNull: false, defaultValue: "pending" },
        transferredAt: { type: Sequelize.DATE },
        ...timestamps,
      }, { transaction });
      await queryInterface.sequelize.query(
        `ALTER TABLE dart_transfers ADD CONSTRAINT dart_transfer_valid
          CHECK (amount > 0 AND "donorId" <> "recipientId"
                 AND status IN ('pending', 'cancelled', 'completed')
                 AND ((status = 'completed') = ("transferredAt" IS NOT NULL)))`,
        { transaction },
      );
      await queryInterface.createTable("dart_draw_batches", {
        id: { type: Sequelize.UUID, primaryKey: true },
        userId: userReference,
        characterIds: { type: Sequelize.ARRAY(Sequelize.INTEGER), allowNull: false },
        status: { type: Sequelize.STRING, allowNull: false },
        delivery: { type: Sequelize.JSONB },
        ...timestamps,
      }, { transaction });
      await queryInterface.addIndex("dart_draw_batches", ["status", "userId"], {
        where: { status: ["prepared", "observed"] }, transaction,
      });
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.removeConstraint("dart_players", "dart_balance_with_reservations", { transaction });
      await queryInterface.removeColumn("dart_players", "dartsReserved", { transaction });
      await queryInterface.dropTable("dart_draw_batches", { transaction });
      await queryInterface.dropTable("dart_transfers", { transaction });
    });
  },
};
