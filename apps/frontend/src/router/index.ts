import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import CheckInView from '@/views/CheckInView.vue'
import CheckOutView from '@/views/CheckOutView.vue'
import HomeView from '@/views/HomeView.vue'
import LoginView from '@/views/LoginView.vue'
import StaffDashboardView from '@/views/StaffDashboardView.vue'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      name: 'home',
      component: HomeView,
      beforeEnter: (to) => {
        if (typeof to.query.code === 'string' && to.query.code.trim().length > 0) {
          return { name: 'check-in', query: { code: to.query.code.trim() } }
        }
        if (typeof to.query.exit === 'string' && to.query.exit.trim().length > 0) {
          return { name: 'check-out', query: { code: to.query.exit.trim() } }
        }
      },
    },
    {
      path: '/check-in',
      name: 'check-in',
      component: CheckInView,
    },
    {
      path: '/check-out',
      name: 'check-out',
      component: CheckOutView,
    },
    {
      path: '/login',
      name: 'login',
      component: LoginView,
      meta: { guestOnly: true },
    },
    {
      path: '/staff/:section(gate|today|logbook|reports|admin)?',
      name: 'staff-dashboard',
      component: StaffDashboardView,
      meta: { requiresAuth: true },
    },
  ],
})

router.beforeEach(async (to) => {
  const requiresAuth = Boolean(to.meta.requiresAuth)
  const guestOnly = Boolean(to.meta.guestOnly)
  if (!requiresAuth && !guestOnly) return true

  const auth = useAuthStore()
  await auth.loadSession()

  if (requiresAuth && !auth.user) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }

  if (guestOnly && auth.user) {
    return { name: 'staff-dashboard' }
  }

  const allowedRoles = to.meta.roles as Array<'guard' | 'admin'> | undefined
  if (allowedRoles && auth.user && !allowedRoles.includes(auth.user.role)) {
    return { name: 'staff-dashboard' }
  }

  return true
})

export default router
