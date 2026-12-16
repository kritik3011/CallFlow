import { PrismaClient, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { ensureRbacSeedData } from '../services/rbac.service';

export async function ensureSeedData(prisma: PrismaClient) {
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

  const adminCount = await prisma.user.count({ where: { role: UserRole.ADMIN } });
  if (adminCount === 0) {
    const passwordHash = await bcrypt.hash('Admin@123', 12);
    await prisma.user.create({
      data: {
        email: 'admin@callflow.local',
        name: 'Admin User',
        passwordHash,
        role: UserRole.ADMIN,
        canViewAllLeads: true,
        isSuperAdmin: true,
      },
    });
  } else {
    // Ensure existing primary seeded admin has Super Admin rights if no Super Admin exists yet
    const superAdminCount = await prisma.user.count({ where: { isSuperAdmin: true } });
    if (superAdminCount === 0) {
      await prisma.user.updateMany({
        where: { email: 'admin@callflow.local', role: UserRole.ADMIN },
        data: { isSuperAdmin: true },
      });
    }
  }

  const ceoCount = await prisma.user.count({ where: { role: UserRole.CEO } });
  if (ceoCount === 0) {
    const ceoPasswordHash = await bcrypt.hash('Ceo@1234', 12);
    await prisma.user.create({
      data: {
        email: 'ceo@callflow.local',
        name: 'CEO User',
        passwordHash: ceoPasswordHash,
        role: UserRole.CEO,
        canViewAllLeads: true,
      },
    });
  }

  await ensureRbacSeedData(prisma);
}
