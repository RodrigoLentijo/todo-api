import 'dotenv/config'
import { randomInt } from 'node:crypto'
import express from 'express'
import cors from 'cors'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { prisma } from './prisma.js'
import { enviarCodigo } from './correo.js'

const app = express()
const PUERTO = process.env.PORT ?? 3001
const JWT_SECRET = process.env.JWT_SECRET

const MINUTOS_VIGENCIA = 10
const MAX_INTENTOS = 5
const SEGUNDOS_ENTRE_ENVIOS = 60

const COLOR_VALIDO = /^#[0-9a-fA-F]{6}$/

if (!JWT_SECRET) {
  throw new Error('Falta JWT_SECRET en el archivo .env')
}

const ORIGENES = (process.env.FRONTEND_URL ?? 'http://localhost:5173').split(',')
app.use(cors({ origin: ORIGENES }))
app.use(express.json())

function crearToken(usuario) {
  return jwt.sign({ sub: usuario.id }, JWT_SECRET, { expiresIn: '7d' })
}

async function autenticar(req, res, next) {
  const [tipo, token] = (req.headers.authorization ?? '').split(' ')
  if (tipo !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Falta el token' })
  }

  let datos
  try {
    datos = jwt.verify(token, JWT_SECRET)
  } catch {
    return res.status(401).json({ error: 'Token inválido o vencido' })
  }

  const usuario = await prisma.usuario.findUnique({
    where: { id: Number(datos.sub) },
    select: { sesionVersion: true },
  })

  if (!usuario || usuario.sesionVersion !== (datos.ver ?? 0)) {
    return res.status(401).json({ error: 'La sesión ya no es válida' })
  }

  req.usuarioId = Number(datos.sub)
  next()
}

async function enviarNuevoCodigo(usuario) {
  const codigo = String(randomInt(0, 1000000)).padStart(6, '0')
  const codigoHash = await bcrypt.hash(codigo, 10)
  const codigoVence = new Date(Date.now() + MINUTOS_VIGENCIA * 60 * 1000)

  await prisma.usuario.update({
    where: { id: usuario.id },
    data: { codigoHash, codigoVence, intentos: 0 },
  })
  await enviarCodigo(usuario.email, codigo)
}

async function categoriaDelUsuario(categoriaId, usuarioId) {
  if (!Number.isInteger(categoriaId)) return null
  return prisma.categoria.findFirst({ where: { id: categoriaId, usuarioId } })
}

function crearToken(usuario) {
  return jwt.sign(
    { sub: usuario.id, ver: usuario.sesionVersion },
    JWT_SECRET,
    { expiresIn: '7d' }
  )
}

app.post('/api/registro', async (req, res) => {
  const email = (req.body.email ?? '').trim().toLowerCase()
  const password = req.body.password ?? ''

  if (email === '' || password.length < 8) {
    return res
      .status(400)
      .json({ error: 'Email obligatorio y contraseña de al menos 8 caracteres' })
  }

  const existente = await prisma.usuario.findUnique({ where: { email } })
  if (existente) {
    return res.status(409).json({ error: 'Ese email ya está registrado' })
  }

  const hash = await bcrypt.hash(password, 10)
  const usuario = await prisma.usuario.create({
    data: { email, password: hash },
  })
    try {
    await enviarNuevoCodigo(usuario)
  } catch (error) {
    console.error('No se pudo enviar el correo:', error.message)
    return res.status(502).json({
      error:
        'Creamos tu cuenta, pero no pudimos enviar el correo. Iniciá sesión y pedí un código nuevo.',
    })
  }

  res.status(201).json({
    mensaje: 'Te enviamos un código de verificación',
    email: usuario.email,
  })
})

app.post('/api/verificar', async (req, res) => {
  const email = (req.body.email ?? '').trim().toLowerCase()
  const codigo = String(req.body.codigo ?? '').trim()

  const rechazar = () =>
    res.status(400).json({
      error: 'Código incorrecto, vencido o con demasiados intentos. Pedí uno nuevo.',
    })

  const usuario = await prisma.usuario.findUnique({ where: { email } })
  if (!usuario || usuario.verificado || !usuario.codigoHash || !usuario.codigoVence) {
    return rechazar()
  }
  if (usuario.codigoVence < new Date() || usuario.intentos >= MAX_INTENTOS) {
    return rechazar()
  }

  const coincide = await bcrypt.compare(codigo, usuario.codigoHash)
  if (!coincide) {
    await prisma.usuario.update({
      where: { id: usuario.id },
      data: { intentos: { increment: 1 } },
    })
    return rechazar()
  }

  await prisma.usuario.update({
    where: { id: usuario.id },
    data: { verificado: true, codigoHash: null, codigoVence: null, intentos: 0 },
  })

  res.json({ token: crearToken(usuario), email: usuario.email })
})

app.post('/api/reenviar', async (req, res) => {
  const email = (req.body.email ?? '').trim().toLowerCase()
  const usuario = await prisma.usuario.findUnique({ where: { email } })

  if (usuario && !usuario.verificado) {
    const ultimoEnvio = usuario.codigoVence
      ? usuario.codigoVence.getTime() - MINUTOS_VIGENCIA * 60 * 1000
      : 0
    const pasaron = (Date.now() - ultimoEnvio) / 1000

    if (pasaron >= SEGUNDOS_ENTRE_ENVIOS) {
            try {
        await enviarNuevoCodigo(usuario)
      } catch (error) {
        console.error('No se pudo enviar el correo:', error.message)
        return res.status(502).json({
          error: 'No pudimos enviar el correo. Probá de nuevo en unos minutos.',
        })
      }
    }
  }

  res.json({
    mensaje: 'Si la cuenta existe y falta verificarla, te enviamos un código nuevo',
  })
})

app.post('/api/login', async (req, res) => {
  const email = (req.body.email ?? '').trim().toLowerCase()
  const password = req.body.password ?? ''

  const usuario = await prisma.usuario.findUnique({ where: { email } })
  const valido = usuario && (await bcrypt.compare(password, usuario.password))

  if (!valido) {
    return res.status(401).json({ error: 'Email o contraseña incorrectos' })
  }

  if (!usuario.verificado) {
    return res.status(403).json({
      error: 'Verificá tu correo antes de ingresar',
      requiereVerificacion: true,
    })
  }

  res.json({ token: crearToken(usuario), email: usuario.email })
})

app.get('/api/salud', (req, res) => {
  res.json({ ok: true })
})

app.get('/api/tareas', autenticar, async (req, res) => {
  const tareas = await prisma.tarea.findMany({
    where: { usuarioId: req.usuarioId },
    orderBy: { id: 'asc' },
  })
  res.json(tareas)
})

app.post('/api/tareas', autenticar, async (req, res) => {
  const texto = (req.body.texto ?? '').trim()
  if (texto === '') {
    return res.status(400).json({ error: 'El texto es obligatorio' })
  }

  let categoriaId = null
  if (req.body.categoriaId != null) {
    categoriaId = Number(req.body.categoriaId)
    const categoria = await categoriaDelUsuario(categoriaId, req.usuarioId)
    if (!categoria) {
      return res.status(400).json({ error: 'Categoría inválida' })
    }
  }

  const nueva = await prisma.tarea.create({
    data: { texto, usuarioId: req.usuarioId, categoriaId },
  })
  res.status(201).json(nueva)
})

app.patch('/api/tareas/:id', autenticar, async (req, res) => {
  const id = Number(req.params.id)
  const datos = {}

  if (typeof req.body.completada === 'boolean') {
    datos.completada = req.body.completada
  }

  if ('categoriaId' in req.body) {
    if (req.body.categoriaId === null) {
      datos.categoriaId = null
    } else {
      const categoriaId = Number(req.body.categoriaId)
      const categoria = await categoriaDelUsuario(categoriaId, req.usuarioId)
      if (!categoria) {
        return res.status(400).json({ error: 'Categoría inválida' })
      }
      datos.categoriaId = categoriaId
    }
  }

  if (Object.keys(datos).length === 0) {
    return res.status(400).json({ error: 'No hay nada para actualizar' })
  }

  try {
    const actualizada = await prisma.tarea.update({
      where: { id, usuarioId: req.usuarioId },
      data: datos,
    })
    res.json(actualizada)
  } catch (error) {
    if (error.code === 'P2025') {
      return res.status(404).json({ error: 'Tarea no encontrada' })
    }
    throw error
  }
})

app.delete('/api/tareas/:id', autenticar, async (req, res) => {
  const id = Number(req.params.id)

  try {
    await prisma.tarea.delete({ where: { id, usuarioId: req.usuarioId } })
    res.status(204).send()
  } catch (error) {
    if (error.code === 'P2025') {
      return res.status(404).json({ error: 'Tarea no encontrada' })
    }
    throw error
  }
})

app.get('/api/categorias', autenticar, async (req, res) => {
  const categorias = await prisma.categoria.findMany({
    where: { usuarioId: req.usuarioId },
    orderBy: { id: 'asc' },
  })
  res.json(categorias)
})

app.post('/api/categorias', autenticar, async (req, res) => {
  const nombre = (req.body.nombre ?? '').trim()
  const color = req.body.color ?? ''

  if (nombre === '' || nombre.length > 30) {
    return res
      .status(400)
      .json({ error: 'El nombre es obligatorio (máximo 30 caracteres)' })
  }
  if (!COLOR_VALIDO.test(color)) {
    return res.status(400).json({ error: 'Color inválido' })
  }

  try {
    const nueva = await prisma.categoria.create({
      data: { nombre, color, usuarioId: req.usuarioId },
    })
    res.status(201).json(nueva)
  } catch (error) {
    if (error.code === 'P2002') {
      return res
        .status(409)
        .json({ error: 'Ya tenés una categoría con ese nombre' })
    }
    throw error
  }
})

app.delete('/api/categorias/:id', autenticar, async (req, res) => {
  const id = Number(req.params.id)

  try {
    await prisma.categoria.delete({ where: { id, usuarioId: req.usuarioId } })
    res.status(204).send()
  } catch (error) {
    if (error.code === 'P2025') {
      return res.status(404).json({ error: 'Categoría no encontrada' })
    }
    throw error
  }
})

app.post('/api/cambiar-password', autenticar, async (req, res) => {
  const actual = req.body.actual ?? ''
  const nueva = req.body.nueva ?? ''

  if (typeof actual !== 'string' || typeof nueva !== 'string' || nueva.length < 8) {
    return res
      .status(400)
      .json({ error: 'La contraseña nueva debe tener al menos 8 caracteres' })
  }
  if (nueva === actual) {
    return res
      .status(400)
      .json({ error: 'La contraseña nueva debe ser distinta de la actual' })
  }

  const usuario = await prisma.usuario.findUnique({
    where: { id: req.usuarioId },
  })
  const correcta = usuario && (await bcrypt.compare(actual, usuario.password))

  if (!correcta) {
    return res.status(400).json({ error: 'La contraseña actual no es correcta' })
  }

  const hash = await bcrypt.hash(nueva, 10)
  await prisma.usuario.update({
    where: { id: usuario.id },
    data: { password: hash },
  })

  res.json({ mensaje: 'Contraseña actualizada' })
})

app.get('/api/perfil', autenticar, async (req, res) => {
  const usuario = await prisma.usuario.findUnique({
    where: { id: req.usuarioId },
    select: { email: true, nombre: true },
  })

  if (!usuario) {
    return res.status(404).json({ error: 'Usuario no encontrado' })
  }
  res.json(usuario)
})

app.patch('/api/perfil', autenticar, async (req, res) => {
  if (typeof req.body.nombre !== 'string') {
    return res.status(400).json({ error: 'Nombre inválido' })
  }

  const nombre = req.body.nombre.trim()
  if (nombre.length > 30) {
    return res.status(400).json({ error: 'El nombre puede tener hasta 30 caracteres' })
  }

  const usuario = await prisma.usuario.update({
    where: { id: req.usuarioId },
    data: { nombre: nombre === '' ? null : nombre },
    select: { email: true, nombre: true },
  })
  res.json(usuario)
})


app.post('/api/olvide-password', async (req, res) => {
  const email = String(req.body.email ?? '').trim().toLowerCase()
  const usuario = email === ''
    ? null
    : await prisma.usuario.findUnique({ where: { email } })

  if (usuario && usuario.verificado) {
    const ultimoEnvio = usuario.resetVence
      ? usuario.resetVence.getTime() - MINUTOS_VIGENCIA * 60 * 1000
      : 0
    const pasaron = (Date.now() - ultimoEnvio) / 1000

    if (pasaron >= SEGUNDOS_ENTRE_ENVIOS) {
      const codigo = String(randomInt(0, 1000000)).padStart(6, '0')

      await prisma.usuario.update({
        where: { id: usuario.id },
        data: {
          resetHash: await bcrypt.hash(codigo, 10),
          resetVence: new Date(Date.now() + MINUTOS_VIGENCIA * 60 * 1000),
        },
      })

      enviarCodigo(usuario.email, codigo, 'restablecer').catch((error) =>
        console.error('No se pudo enviar el correo:', error.message)
      )
    }
  }

  res.json({
    mensaje:
      'Si el email está registrado, te enviamos un código para restablecer la contraseña',
  })
})

app.post('/api/restablecer-password', async (req, res) => {
  const email = String(req.body.email ?? '').trim().toLowerCase()
  const codigo = String(req.body.codigo ?? '').trim()
  const nueva = req.body.nueva

  if (typeof nueva !== 'string' || nueva.length < 8) {
    return res
      .status(400)
      .json({ error: 'La contraseña nueva debe tener al menos 8 caracteres' })
  }

  const rechazar = () =>
    res.status(400).json({ error: 'Código incorrecto o vencido. Pedí uno nuevo.' })

  const usuario = await prisma.usuario.findUnique({ where: { email } })
  if (
    !usuario ||
    !usuario.resetHash ||
    !usuario.resetVence ||
    usuario.resetVence < new Date()
  ) {
    return rechazar()
  }

  const coincide = await bcrypt.compare(codigo, usuario.resetHash)
  if (!coincide) {
    return rechazar()
  }

  const hash = await bcrypt.hash(nueva, 10)
  await prisma.usuario.update({
    where: { id: usuario.id },
    data: {
      password: hash,
      resetHash: null,
      resetVence: null,
      sesionVersion: { increment: 1 },
    },
  })

  res.json({ mensaje: 'Contraseña actualizada' })
})

app.listen(PUERTO, () => {
  console.log(`API escuchando en http://localhost:${PUERTO}`)
})