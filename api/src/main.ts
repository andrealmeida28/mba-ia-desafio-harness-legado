import { API_URL, env } from './config/env'
import { app } from './http/app'

app.listen(env.PORT, () => {
  console.log(`API rodando em ${API_URL}`)
})
