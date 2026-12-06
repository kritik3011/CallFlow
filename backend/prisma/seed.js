"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ensureSeedData = ensureSeedData;
const client_1 = require("@prisma/client");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
async function ensureSeedData(prisma) {
    const defaultStages = [
        { key: 'NEW_LEAD', name: 'New Lead', color: '#3b82f6', sortOrder: 1, isSystem: true, isTerminal: false },
        { key: 'CONTACTED', name: 'Contacted', color: '#8b5cf6', sortOrder: 2, isSystem: true, isTerminal: false },
        { key: 'INTERESTED', name: 'Interested', color: '#f59e0b', sortOrder: 3, isSystem: true, isTerminal: false },
        { key: 'FOLLOW_UP', name: 'Follow-up', color: '#06b6d4', sortOrder: 4, isSystem: true, isTerminal: false },
        { key: 'CONVERTED', name: 'Converted', color: '#10b981', sortOrder: 5, isSystem: true, isTerminal: true },
        { key: 'LOST', name: 'Lost', color: '#ef4444', sortOrder: 6, isSystem: true, isTerminal: true },
    ];
    for (const stage of defaultStages) {
        await prisma.pipelineStage.upsert({
            where: { key: stage.key },
            update: {},
            create: stage,
        });
    }
    const defaultSources = ['Website', 'Instagram Ads', 'Google Ads', 'Referral', 'Walk-in', 'WhatsApp'];
    for (const name of defaultSources) {
        await prisma.leadSource.upsert({
            where: { name },
            update: {},
            create: { name },
        });
    }
    const defaultCourses = [
        'Full Stack Web Development',
        'Data Science & AI',
        'Digital Marketing',
        'UI/UX Design',
        'Cloud & DevOps',
    ];
    for (const name of defaultCourses) {
        await prisma.course.upsert({
            where: { name },
            update: {},
            create: { name },
        });
    }
    // Ensure initial admin account exists for first-time login
    const adminCount = await prisma.user.count({ where: { role: client_1.UserRole.ADMIN } });
    if (adminCount === 0) {
        const passwordHash = await bcryptjs_1.default.hash('Admin@123', 12);
        await prisma.user.create({
            data: {
                email: 'admin@callflow.local',
                name: 'Admin User',
                passwordHash,
                role: client_1.UserRole.ADMIN,
                canViewAllLeads: true,
            },
        });
    }
}
if (require.main === module) {
    const prisma = new client_1.PrismaClient();
    ensureSeedData(prisma)
        .then(async () => {
        console.log('Seed completed.');
        await prisma.$disconnect();
    })
        .catch(async (e) => {
        console.error(e);
        await prisma.$disconnect();
        process.exit(1);
    });
}
