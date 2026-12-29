import { Router } from 'express'
import { statsService } from '../../composition'
import { asyncHandler } from '../errors'
import { requireAuth, requireRole } from '../middlewares/auth'

const router = Router()

router.get(
  '/',
  requireAuth,
  requireRole('admin'),
  asyncHandler(async (_req, res) => {
    res.json(await statsService.getTicketStats())
  }),
)

export default router
