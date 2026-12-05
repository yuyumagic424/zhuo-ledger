/**
 * 分类 → Obsidian 原生图标名。
 *
 * 只用 lucide 里真实存在的名字；写错的话 `obsidianIcon` 会校验并退回圆点，
 * 不会在界面上留一个空方块。二级分类缺省继承一级的图标，避免下拉里
 * 一片同款图标反而看不出区别——需要区分的地方才单独指定。
 */

import { BUILTIN_CATEGORIES } from '../core/classify/index'
import type { Category } from '../core/model/types'

const ICONS: Record<string, string> = {
  // 餐饮
  cat_food: 'utensils',
  cat_food_takeout: 'bike',
  cat_food_dinein: 'utensils',
  cat_food_coffee: 'coffee',
  cat_food_drink: 'cup-soda',
  cat_food_snack: 'candy',
  cat_food_grocery: 'shopping-basket',

  // 交通
  cat_transport: 'bus',
  cat_transport_public: 'train-front',
  cat_transport_taxi: 'car-taxi-front',
  cat_transport_fuel: 'fuel',
  cat_transport_parking: 'square-parking',
  cat_transport_train_plane: 'plane',

  // 购物
  cat_shopping: 'shopping-bag',
  cat_shopping_daily: 'package',
  cat_shopping_digital: 'laptop',
  cat_shopping_clothing: 'shirt',
  cat_shopping_beauty: 'sparkles',

  // 居住
  cat_housing: 'home',
  cat_housing_rent: 'key-round',
  cat_housing_property: 'building-2',
  cat_housing_utility: 'zap',
  cat_housing_renovation: 'hammer',

  // 通讯
  cat_telecom: 'smartphone',
  cat_telecom_phone: 'phone',
  cat_telecom_broadband: 'wifi',
  cat_telecom_data: 'signal',

  // 娱乐
  cat_entertainment: 'gamepad-2',
  cat_entertainment_video: 'film',
  cat_entertainment_music: 'music',
  cat_entertainment_game: 'gamepad-2',
  cat_entertainment_subscription: 'repeat',
  cat_entertainment_sport: 'dumbbell',

  // 医疗
  cat_medical: 'heart-pulse',
  cat_medical_clinic: 'stethoscope',
  cat_medical_medicine: 'pill',
  cat_medical_dental: 'smile',
  cat_medical_checkup: 'clipboard-check',

  // 教育
  cat_education: 'graduation-cap',
  cat_education_tuition: 'school',
  cat_education_book: 'book-open',
  cat_education_training: 'presentation',

  // 人情
  cat_social: 'gift',
  cat_social_redpacket: 'gift',
  cat_social_gift: 'gift',
  cat_social_treat: 'users',
  cat_social_donation: 'hand-heart',

  // 宠物
  cat_pet: 'paw-print',
  cat_pet_medical: 'stethoscope',
  cat_pet_supplies: 'package',
  cat_pet_grooming: 'sparkles',
  cat_pet_boarding: 'home',

  // 旅行
  cat_travel: 'plane',
  cat_travel_hotel: 'bed-double',
  cat_travel_ticket: 'ticket',
  cat_travel_visa: 'file-badge',
  cat_travel_tour: 'map',

  // 其他
  cat_other: 'tag',
  cat_other_misc: 'tag',
  cat_other_uncategorized: 'circle-help',
  cat_other_tax: 'receipt',
  cat_other_social_insurance: 'shield',
  cat_other_software: 'app-window',

  // 收入
  cat_income: 'banknote',
  cat_income_salary: 'banknote',
  cat_income_bonus: 'award',
  cat_income_redpacket: 'gift',
  cat_income_invest: 'trending-up',
  cat_income_other: 'plus-circle',
}

const FALLBACK = 'shopping-basket'

/** 分类图标名；二级缺省继承父级，认不出的给一个篮子 */
export function categoryIcon(categoryId: string): string {
  const direct = ICONS[categoryId]
  if (direct !== undefined) return direct

  const category: Category | undefined = BUILTIN_CATEGORIES.find(
    (item) => item.id === categoryId,
  )
  if (category?.parentId !== undefined) {
    const parent = ICONS[category.parentId]
    if (parent !== undefined) return parent
  }
  return FALLBACK
}
