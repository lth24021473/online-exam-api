import { useRef, useState } from 'react'
import axios from 'axios'
import { authApi, uploadFileToPresignedUrl } from '../api/auth.api'
import { getApiErrorMessage } from '../api/axios'
import { useAuth } from '../auth/useAuth'
import { useAutoDismissNotice } from '../hooks/useAutoDismissNotice'

const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const maxFileSize = 2 * 1024 * 1024

function isValidHttpUrl(value: string): boolean {
  if (value.length > 500) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function useProfileImage(
  userId: string,
  kind: 'avatar' | 'cover',
  initialUrl?: string | null,
) {
  const { updateUser } = useAuth()
  const imageLabel = kind === 'avatar' ? 'Ảnh đại diện' : 'Ảnh bìa'
  const folder = kind === 'avatar' ? 'avatars' : 'covers'

  const [image, setImage] = useState<string | null>(initialUrl ?? null)
  const [prevInitialUrl, setPrevInitialUrl] = useState(initialUrl)
  if (prevInitialUrl !== initialUrl) {
    setPrevInitialUrl(initialUrl)
    if (initialUrl !== undefined) {
      setImage(initialUrl)
    }
  }

  const [saving, setSaving] = useState(false)
  const [storageUnavailable, setStorageUnavailable] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useAutoDismissNotice()
  const updating = useRef(false)

  function emitProfileUpdate(value: string | null, user?: unknown) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('online-exam:profile-updated', {
          detail: { userId, kind, value, user },
        }),
      )
    }
  }

  async function updateImage(file: File) {
    setError('')
    setNotice('')
    if (updating.current) return

    if (!allowedTypes.has(file.type)) {
      setError(
        kind === 'cover'
          ? 'Vui lòng chọn ảnh bìa PNG, JPG hoặc WebP.'
          : 'Vui lòng chọn ảnh PNG, JPG hoặc WebP.',
      )
      return
    }
    if (file.size > maxFileSize) {
      setError(`${imageLabel} phải có dung lượng tối đa 2 MB.`)
      return
    }

    updating.current = true
    setSaving(true)
    try {
      // Step 1: Request presigned upload URL from backend
      const { uploadUrl, filePublicUrl } = await authApi.generateUploadUrl({
        fileName: file.name,
        mimeType: file.type,
        folder,
      })

      // Step 2: Upload binary file directly to S3/MinIO (without Authorization header)
      await uploadFileToPresignedUrl(uploadUrl, file, file.type)

      // Step 3: Save filePublicUrl via PATCH /users/me
      const updatedUser = await authApi.updateProfile({ [kind]: filePublicUrl })
      setStorageUnavailable(false)
      setImage(updatedUser[kind] ?? filePublicUrl)
      updateUser(updatedUser)
      emitProfileUpdate(filePublicUrl, updatedUser)
      setNotice(`Đã cập nhật ${imageLabel.toLowerCase()}.`)
    } catch (failure: unknown) {
      if (axios.isAxiosError(failure) && failure.response?.status === 503) {
        setStorageUnavailable(true)
        setError(
          'Dịch vụ lưu trữ ảnh S3/MinIO chưa được cấu hình trên máy chủ. Bạn có thể dán trực tiếp URL ảnh công khai bên dưới.',
        )
      } else {
        setError(
          axios.isAxiosError(failure)
            ? getApiErrorMessage(failure)
            : failure instanceof Error
              ? failure.message
              : `Không thể cập nhật ${imageLabel.toLowerCase()}. Vui lòng thử lại.`,
        )
      }
    } finally {
      updating.current = false
      setSaving(false)
    }
  }

  async function updateImageUrl(rawUrl: string) {
    setError('')
    setNotice('')
    if (updating.current) return

    const trimmed = rawUrl.trim()
    if (!trimmed) {
      setError('Vui lòng nhập đường dẫn URL ảnh.')
      return
    }
    if (trimmed.length > 500) {
      setError('URL ảnh tối đa 500 ký tự.')
      return
    }
    if (!isValidHttpUrl(trimmed)) {
      setError('URL phải bắt đầu bằng http:// hoặc https:// hợp lệ.')
      return
    }
    if (/^https?:\/\/localhost(?::\d+)?(?:\/|$)/i.test(trimmed)) {
      setError(
        'Backend không chấp nhận URL localhost; vui lòng dùng domain hợp lệ hoặc 127.0.0.1.',
      )
      return
    }

    updating.current = true
    setSaving(true)
    try {
      const updatedUser = await authApi.updateProfile({ [kind]: trimmed })
      setImage(updatedUser[kind] ?? trimmed)
      updateUser(updatedUser)
      emitProfileUpdate(trimmed, updatedUser)
      setNotice(`Đã lưu URL ${imageLabel.toLowerCase()}.`)
    } catch (failure: unknown) {
      setError(getApiErrorMessage(failure))
    } finally {
      updating.current = false
      setSaving(false)
    }
  }

  async function removeImage() {
    setError('')
    setNotice('')
    if (updating.current) return

    updating.current = true
    setSaving(true)
    try {
      const updatedUser = await authApi.updateProfile({ [kind]: null })
      setImage(null)
      updateUser(updatedUser)
      emitProfileUpdate(null, updatedUser)
      setNotice(`Đã xóa ${imageLabel.toLowerCase()}.`)
    } catch (failure: unknown) {
      setError(getApiErrorMessage(failure))
    } finally {
      updating.current = false
      setSaving(false)
    }
  }

  return {
    image,
    saving,
    storageUnavailable,
    error,
    notice,
    updateImage,
    updateImageUrl,
    removeImage,
  }
}
