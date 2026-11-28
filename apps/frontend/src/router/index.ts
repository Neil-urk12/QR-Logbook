import { createRouter, createWebHistory } from 'vue-router'
import CheckInView from '@/views/CheckInView.vue'
import HomeView from '@/views/HomeView.vue'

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
      },
    },
    {
      path: '/check-in',
      name: 'check-in',
      component: CheckInView,
    },
  ],
})

export default router
