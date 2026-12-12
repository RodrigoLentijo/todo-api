import nodemailer from 'nodemailer'

const BREVO_API_KEY = process.env.BREVO_API_KEY
const MAIL_REMITENTE = process.env.MAIL_REMITENTE
const MAIL_NOMBRE = process.env.MAIL_NOMBRE ?? 'Mis tareas'

// Producción: API web de Brevo (HTTPS, no usa SMTP)
async function enviarConBrevo(destino, asunto, texto) {
  const respuesta = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'api-key': BREVO_API_KEY,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      sender: { name: MAIL_NOMBRE, email: MAIL_REMITENTE },
      to: [{ email: destino }],
      subject: asunto,
      textContent: texto,
    }),
    signal: AbortSignal.timeout(15000),
  })

  if (!respuesta.ok) {
    const detalle = await respuesta.text()
    throw new Error(`Brevo respondió ${respuesta.status}: ${detalle}`)
  }
}

// Desarrollo: Ethereal, una bandeja de mentira
let transporte

async function obtenerTransporte() {
  if (transporte) return transporte

  const cuenta = await nodemailer.createTestAccount()
  transporte = nodemailer.createTransport({
    host: cuenta.smtp.host,
    port: cuenta.smtp.port,
    secure: cuenta.smtp.secure,
    auth: { user: cuenta.user, pass: cuenta.pass },
    connectionTimeout: 10000,
  })
  return transporte
}

async function enviarConEthereal(destino, asunto, texto) {
  const t = await obtenerTransporte()
  const info = await t.sendMail({
    from: '"Mis tareas" <no-responder@mistareas.test>',
    to: destino,
    subject: asunto,
    text: texto,
  })
  console.log('Vista previa del correo:', nodemailer.getTestMessageUrl(info))
}

export async function enviarCodigo(destino, codigo, motivo = 'verificacion') {
  const restablecer = motivo === 'restablecer'

  const asunto = restablecer
    ? 'Código para restablecer tu contraseña'
    : 'Tu código de verificación'
  const texto = restablecer
    ? `Tu código para restablecer la contraseña es ${codigo}. Vence en 10 minutos. Si no lo pediste vos, ignorá este mensaje.`
    : `Tu código de verificación es ${codigo}. Vence en 10 minutos.`

  if (BREVO_API_KEY && MAIL_REMITENTE) {
    await enviarConBrevo(destino, asunto, texto)
  } else {
    await enviarConEthereal(destino, asunto, texto)
  }
}