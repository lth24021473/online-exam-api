import { useProfileImage } from './useProfileImage'

export function useProfileAvatar(userId: string, initialUrl?: string | null) {
  const {
    image,
    saving,
    storageUnavailable,
    error,
    notice,
    updateImage,
    updateImageUrl,
    removeImage,
  } = useProfileImage(userId, 'avatar', initialUrl)
  return {
    avatar: image,
    saving,
    storageUnavailable,
    error,
    notice,
    updateAvatar: updateImage,
    updateAvatarUrl: updateImageUrl,
    removeAvatar: removeImage,
  }
}
